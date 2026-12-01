// Pure-Dart abstractions injected into AnalyticsCore.
//
// This file (like everything under lib/src/core/) must NOT import
// package:flutter so the core can be tested with plain `dart test`.

import 'dart:math';

/// Returns the current wall-clock time in epoch milliseconds.
typedef Clock = int Function();

/// Default [Clock] backed by [DateTime.now].
int systemClock() => DateTime.now().millisecondsSinceEpoch;

/// Result of a single batch upload attempt.
class TransportResult {
  const TransportResult(this.statusCode, {this.retryAfter});

  /// HTTP status code. `0` means a network error / no response.
  final int statusCode;

  /// Parsed `Retry-After` header, if the server sent one.
  final Duration? retryAfter;

  @override
  String toString() =>
      'TransportResult($statusCode${retryAfter == null ? '' : ', retryAfter: $retryAfter'})';
}

/// Sends one batch envelope (already a JSON-encodable map) to the ingestion
/// service. Implementations should not throw; if they do, the core treats the
/// attempt as a transient network error.
abstract class Transport {
  Future<TransportResult> send(Map<String, dynamic> batch);
}

/// Minimal async key-value store used to persist consent and `anon_id`.
abstract class KeyValueStorage {
  Future<String?> get(String key);
  Future<void> set(String key, String value);
  Future<void> remove(String key);
}

/// Simple in-memory [KeyValueStorage]; used by tests and as a fallback.
class InMemoryStorage implements KeyValueStorage {
  InMemoryStorage([Map<String, String>? initial])
      : values = <String, String>{...?initial};

  final Map<String, String> values;

  @override
  Future<String?> get(String key) async => values[key];

  @override
  Future<void> set(String key, String value) async {
    values[key] = value;
  }

  @override
  Future<void> remove(String key) async {
    values.remove(key);
  }
}

/// Coarse device context sent in the batch envelope. Deliberately has no
/// device model, no device id and only the OS *major* version.
class DeviceInfo {
  const DeviceInfo({
    required this.platform,
    this.osVersion,
    this.uiToolkit = 'flutter',
    this.formFactor,
  });

  /// `android` | `ios` | `web` | `other`
  final String platform;

  /// Major OS version only, e.g. `"18"`. Optional.
  final String? osVersion;

  /// Always `flutter` for this SDK.
  final String uiToolkit;

  /// `phone` | `tablet` | `desktop` | `tv` | `other`. Optional.
  final String? formFactor;

  Map<String, Object?> toJson() => <String, Object?>{
        'platform': platform,
        if (osVersion != null) 'os_version': osVersion,
        'ui_toolkit': uiToolkit,
        if (formFactor != null) 'form_factor': formFactor,
      };
}

/// Generates event ids, session ids, batch ids and anon ids.
abstract class IdGenerator {
  String newId();
}

/// RFC 4122 version-4 UUIDs from a cryptographically secure RNG.
class RandomIdGenerator implements IdGenerator {
  RandomIdGenerator([Random? random]) : _random = random ?? Random.secure();

  final Random _random;

  @override
  String newId() {
    final b = List<int>.generate(16, (_) => _random.nextInt(256));
    b[6] = (b[6] & 0x0f) | 0x40; // version 4
    b[8] = (b[8] & 0x3f) | 0x80; // variant 10xx
    final hex = b.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
        '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }
}
