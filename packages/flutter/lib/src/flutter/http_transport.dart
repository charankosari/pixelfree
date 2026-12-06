import 'dart:convert';

import 'package:http/http.dart' as http;

import '../core/interfaces.dart';
import 'platform/platform_stub.dart'
    if (dart.library.io) 'platform/platform_io.dart' as plat;

/// POSTs batches to `{endpoint}/v1/events/batch` using `package:http`.
/// Bodies are gzip-compressed on dart:io platforms (not on web).
class HttpTransport implements Transport {
  HttpTransport({
    required String endpoint,
    required this.projectKey,
    http.Client? client,
    this.timeout = const Duration(seconds: 30),
    this.useGzip = true,
  })  : _uri = Uri.parse(
            '${endpoint.replaceAll(RegExp(r'/+$'), '')}/v1/events/batch'),
        _client = client ?? http.Client();

  final String projectKey;
  final Duration timeout;
  final bool useGzip;
  final Uri _uri;
  final http.Client _client;

  @override
  Future<TransportResult> send(Map<String, dynamic> batch) async {
    try {
      final raw = utf8.encode(jsonEncode(batch));
      final headers = <String, String>{
        // No connection reuse: a pooled socket can die silently on a network
        // change and a POST on it would hang until the timeout.
        'Connection': 'close',
        'Content-Type': 'application/json',
        'X-Project-Key': projectKey,
      };
      List<int> body = raw;
      if (useGzip) {
        final gz = plat.gzipEncode(raw);
        if (gz != null) {
          body = gz;
          headers['Content-Encoding'] = 'gzip';
        }
      }
      final res = await _client
          .post(_uri, headers: headers, body: body)
          .timeout(timeout);
      return TransportResult(
        res.statusCode,
        retryAfter: parseRetryAfter(res.headers['retry-after']),
      );
    } catch (_) {
      // Network error / timeout → transient; never leak details upward.
      return const TransportResult(0);
    }
  }

  void close() => _client.close();
}

/// Parses a `Retry-After` header given in delta-seconds. (The HTTP-date
/// form is not supported; callers fall back to the 60 s default.)
Duration? parseRetryAfter(String? value) {
  if (value == null) return null;
  final secs = int.tryParse(value.trim());
  if (secs == null || secs < 0) return null;
  return Duration(seconds: secs);
}
