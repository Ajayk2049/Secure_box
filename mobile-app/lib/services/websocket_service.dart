import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';
import '../config.dart';
import 'api_service.dart';
import 'secure_storage.dart';

class WebSocketService {
  static final WebSocketService _instance = WebSocketService._internal();
  factory WebSocketService() => _instance;
  WebSocketService._internal();

  final SecureStorage _storage = SecureStorage();
  WebSocketChannel? _channel;
  final Set<String> _joinedRooms = {};
  final StreamController<Map<String, dynamic>> _controller =
      StreamController<Map<String, dynamic>>.broadcast();

  bool _isConnected = false;
  bool _isConnecting = false;
  Timer? _reconnectTimer;
  Timer? _pingTimer;
  Timer? _pongTimeoutTimer;

  Stream<Map<String, dynamic>> get stream => _controller.stream;
  bool get isConnected => _isConnected;

  Future<void> connect() async {
    if (_isConnected || _isConnecting) return;
    _isConnecting = true;
    _reconnectTimer?.cancel();

    try {
      final token = await _storage.getToken();
      if (token == null || token.isEmpty) {
        debugPrint('WebSocket: No auth token found. Skipping connection.');
        _isConnecting = false;
        return;
      }

      try {
        _channel?.sink.close();
      } catch (_) {}

      final uri = Uri.parse('${AppConfig.wsUrl}?token=$token');
      final channel = WebSocketChannel.connect(uri);
      _channel = channel;

      // Wait for the actual WebSocket handshake before marking connected
      try {
        await channel.ready.timeout(const Duration(seconds: 5));
      } catch (e) {
        if (_channel != channel) return;
        debugPrint('WebSocket handshake failed: $e');
        _handleDisconnect();
        return;
      }

      // Guard if disconnect()/another connect() replaced this channel during await
      if (_channel != channel) return;

      _isConnected = true;
      _isConnecting = false;
      _startPingTimer();

      channel.stream.listen(
        (data) {
          if (_channel != channel) return;
          // Any frame from the server proves the socket is alive
          _cancelPongTimeout();
          try {
            final message = jsonDecode(data.toString());
            if (message is Map<String, dynamic>) {
              if (message['type'] == 'PONG') return;
              if (message['type'] == 'ERROR') {
                final err = message['error']?.toString().toLowerCase() ?? '';
                // Only authentication/token errors should trigger token recovery
                if (err.contains('token expired') || err.contains('invalid token') || err.contains('token required')) {
                  _handleExpiredTokenAndReconnect();
                  return;
                }
                // Device-level room authorization errors should not expire the user session
                if (err.contains('unauthorized to monitor device') || err.contains('not found')) {
                  for (final room in _joinedRooms.toList()) {
                    if (err.contains(room.toLowerCase())) {
                      _joinedRooms.remove(room);
                    }
                  }
                  return;
                }
              }
              _controller.add(message);
            }
          } catch (_) {}
        },
        onError: (error) {
          if (_channel != channel) return;
          debugPrint('WebSocket error: $error');
          _handleDisconnect();
        },
        onDone: () {
          if (_channel != channel) return;
          final code = channel.closeCode;
          final reason = channel.closeReason;
          if (code == 4401 || (reason != null && (reason.toLowerCase().contains('expired') || reason.toLowerCase().contains('token')))) {
            debugPrint('WebSocket closed due to expired token (code: $code, reason: $reason). Attempting token refresh...');
            _handleExpiredTokenAndReconnect();
            return;
          }
          _handleDisconnect();
        },
        cancelOnError: true,
      );

      // Re-join existing rooms upon verified connection
      for (final room in _joinedRooms) {
        channel.sink.add(jsonEncode({
          'type': 'JOIN_ROOM',
          'deviceId': room,
        }));
      }

      // Request fresh live device statuses immediately upon verified connection
      requestDevices();
    } catch (e) {
      debugPrint('WebSocket connect exception: $e');
      _handleDisconnect();
    }
  }

  /// Called on app resume: probes an existing socket with a short PONG timeout
  /// so half-open/silently-killed connections reconnect immediately.
  Future<void> verifyOrReconnect() async {
    if (!_isConnected || _channel == null) {
      await connect();
      return;
    }
    _sendPingWithTimeout(const Duration(seconds: 4));
  }

  void _startPingTimer() {
    _pingTimer?.cancel();
    _pingTimer = Timer.periodic(const Duration(seconds: 25), (_) {
      if (_isConnected && _channel != null) {
        _sendPingWithTimeout(const Duration(seconds: 10));
      }
    });
  }

  void _sendPingWithTimeout(Duration timeout) {
    if (!_isConnected || _channel == null) return;
    try {
      _channel?.sink.add(jsonEncode({'type': 'PING'}));
      _pongTimeoutTimer?.cancel();
      final activeChannel = _channel;
      _pongTimeoutTimer = Timer(timeout, () {
        if (_channel != activeChannel) return;
        debugPrint('WebSocket: PONG timed out after ${timeout.inSeconds}s. Forcing reconnect...');
        _forceReconnect();
      });
    } catch (_) {
      _forceReconnect();
    }
  }

  void _cancelPongTimeout() {
    _pongTimeoutTimer?.cancel();
    _pongTimeoutTimer = null;
  }

  void _forceReconnect() {
    final oldChannel = _channel;
    _channel = null;
    _isConnected = false;
    _isConnecting = false;
    _pingTimer?.cancel();
    _cancelPongTimeout();
    try {
      oldChannel?.sink.close();
    } catch (_) {}
    connect();
  }

  void _handleDisconnect() {
    _isConnected = false;
    _isConnecting = false;
    _pingTimer?.cancel();
    _cancelPongTimeout();
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(const Duration(seconds: 4), () {
      connect();
    });
  }

  Future<void> reconnectWithNewToken([String? freshToken]) async {
    disconnect(clearRooms: true);
    if (freshToken != null && freshToken.isNotEmpty) {
      await _storage.saveToken(freshToken);
    }
    await connect();
  }

  void joinRoom(String deviceId) {
    if (deviceId.trim().isEmpty) return;
    final clean = deviceId.trim().toUpperCase();
    _joinedRooms.add(clean);
    if (_isConnected && _channel != null) {
      try {
        _channel?.sink.add(jsonEncode({
          'type': 'JOIN_ROOM',
          'deviceId': clean,
        }));
      } catch (_) {}
    }
  }

  /// Sends an instant unlock command over the active WebSocket connection.
  Future<Map<String, dynamic>> sendUnlockCommand(String deviceId, [int durationMs = 200]) async {
    final clean = deviceId.trim().toUpperCase();
    if (!_isConnected || _channel == null) {
      throw Exception('WebSocket not connected');
    }

    final completer = Completer<Map<String, dynamic>>();

    StreamSubscription? sub;
    Timer? timeoutTimer;

    timeoutTimer = Timer(const Duration(seconds: 8), () {
      sub?.cancel();
      if (!completer.isCompleted) {
        completer.completeError(Exception('Unlock request timed out'));
      }
    });

    sub = stream.listen((msg) {
      if (msg['type'] == 'UNLOCK_ACK' && (msg['deviceId']?.toString().toUpperCase() == clean)) {
        timeoutTimer?.cancel();
        sub?.cancel();
        if (!completer.isCompleted) {
          if (msg['success'] == true) {
            completer.complete(msg);
          } else {
            completer.completeError(Exception(msg['error'] ?? 'Unlock command rejected'));
          }
        }
      }
    });

    try {
      _channel?.sink.add(jsonEncode({
        'type': 'UNLOCK_DEVICE',
        'deviceId': clean,
        'duration': durationMs,
      }));
    } catch (e) {
      timeoutTimer.cancel();
      sub.cancel();
      if (!completer.isCompleted) {
        completer.completeError(e);
      }
    }

    return completer.future;
  }

  /// Requests fresh live device statuses over WebSocket without HTTP polling.
  void requestDevices() {
    if (_isConnected && _channel != null) {
      try {
        _channel?.sink.add(jsonEncode({'type': 'GET_DEVICES'}));
      } catch (_) {}
    }
  }

  void disconnect({bool clearRooms = false}) {
    if (clearRooms) {
      _joinedRooms.clear();
    }
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _pingTimer?.cancel();
    _pingTimer = null;
    _cancelPongTimeout();
    _isConnected = false;
    _isConnecting = false;
    try {
      _channel?.sink.close();
    } catch (_) {}
    _channel = null;
  }

  bool _isRefreshingToken = false;

  Future<void> _handleExpiredTokenAndReconnect() async {
    if (_isRefreshingToken) return;
    _isRefreshingToken = true;

    try {
      _reconnectTimer?.cancel();
      _reconnectTimer = null;
      _pingTimer?.cancel();
      _pingTimer = null;
      _cancelPongTimeout();
      _isConnected = false;
      _isConnecting = false;
      try {
        _channel?.sink.close();
      } catch (_) {}
      _channel = null;

      final newToken = await ApiService().refreshToken();
      if (newToken != null && newToken.isNotEmpty) {
        debugPrint('WebSocket: Token refreshed successfully. Reconnecting WebSocket...');
        connect();
      } else {
        debugPrint('WebSocket: Token refresh failed or session truly expired.');
      }
    } finally {
      _isRefreshingToken = false;
    }
  }

  void dispose() {
    disconnect(clearRooms: true);
    _controller.close();
  }
}
