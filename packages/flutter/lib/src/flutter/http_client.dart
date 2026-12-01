import 'package:http/http.dart' as http;

import '../core/analytics_core.dart';
import 'pixelfree.dart';

/// A `package:http` client that summarizes requests to allowlisted hosts
/// as `request_summary` events (protocol §4d).
///
/// ```dart
/// final client = PixelfreeHttpClient(); // wraps http.Client()
/// await client.get(Uri.parse('https://api.example.com/v1/items/42'));
/// // => request_summary {method: GET, host: api.example.com,
/// //                     route: /v1/items/:id, status_class: 2, duration_ms}
/// ```
///
/// * Only hosts on `AnalyticsConfig.networkHosts` are recorded, and only
///   with `diagnostics` consent; every other request passes through
///   untouched and unmeasured.
/// * Only method, host, a templated route, the status class and the
///   duration leave the device — never the full URL, query string,
///   headers or bodies. Requests to the SDK's own ingestion endpoint are
///   never recorded.
/// * `duration_ms` is the time until the response headers arrive (the body
///   stream is passed through unchanged). A thrown error is recorded as
///   status class `0` and rethrown.
class PixelfreeHttpClient extends http.BaseClient {
  /// Wraps [inner] (default: a new `http.Client()`). [core] defaults to
  /// `Pixelfree.core`; while the SDK is not set up, nothing is recorded.
  PixelfreeHttpClient([http.Client? inner, AnalyticsCore? core])
      : _inner = inner ?? http.Client(),
        _core = core;

  final http.Client _inner;
  final AnalyticsCore? _core;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final core = _core ?? Pixelfree.core;
    String url;
    bool record;
    try {
      url = request.url.toString();
      record =
          core != null && !_isOwnEndpoint(core, url) && core.wantsRequest(url);
    } catch (_) {
      url = '';
      record = false;
    }
    if (!record) return _inner.send(request);

    final sw = Stopwatch()..start();
    http.StreamedResponse response;
    try {
      response = await _inner.send(request);
    } catch (_) {
      _record(core!, request.method, url, 0, sw);
      rethrow;
    }
    _record(core!, request.method, url, response.statusCode, sw);
    return response;
  }

  static bool _isOwnEndpoint(AnalyticsCore core, String url) {
    final endpoint = core.config.endpoint.replaceAll(RegExp(r'/+$'), '');
    return endpoint.isNotEmpty && url.startsWith(endpoint);
  }

  static void _record(
      AnalyticsCore core, String method, String url, int status, Stopwatch sw) {
    try {
      core.request(method, url, status, sw.elapsedMicroseconds / 1000);
    } catch (_) {}
  }

  @override
  void close() => _inner.close();
}
