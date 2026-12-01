// URL -> (host, route template) as specified in protocol §4d.
//
// Pure string handling (no Uri.parse: it throws on some malformed input and
// normalizes differently from the other SDKs). Mirrors
// packages/js-core/src/network.ts exactly; verified by the conformance
// scenarios.

final RegExp _urlRe =
    RegExp(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?//([^/?#]*)([^?#]*)');
final RegExp _safeSegment = RegExp(r'^[A-Za-z0-9_.-]+$');
final RegExp _uuidSegment = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
final RegExp _hex8 = RegExp(r'^[0-9a-fA-F]{8,}$');
final RegExp _digits = RegExp(r'^\d+$');
final RegExp _port = RegExp(r':\d*$');
final RegExp _hostRe = RegExp(r'^[a-z0-9.-]{1,253}$');
final RegExp _queryOrFragment = RegExp(r'[?#]');

const int kMaxRouteSegments = 8;
const int kMaxRouteLength = 128;

/// Methods sent as-is; anything else becomes `OTHER`.
const List<String> kHttpMethods = <String>[
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
];

/// Upper-cases [method] and maps unknown methods to `OTHER`.
String normalizeMethod(String method) {
  final m = method.toUpperCase();
  return kHttpMethods.contains(m) ? m : 'OTHER';
}

/// Lower-cased hostname without credentials or port; null if [url] is not
/// absolute (or is an IPv6 literal, which is not supported as a host).
String? hostOf(String url) {
  final m = _urlRe.firstMatch(url);
  if (m == null) return null;
  var authority = m.group(1)!;
  final at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.substring(at + 1);
  if (authority.startsWith('[')) return null;
  final host = authority.replaceFirst(_port, '').toLowerCase();
  return _hostRe.hasMatch(host) ? host : null;
}

/// `exact.host` or `*.suffix` (subdomains only, never the apex).
bool hostAllowed(String host, Iterable<String> allow) {
  for (final rule in allow) {
    final r = rule.toLowerCase();
    if (r.startsWith('*.')) {
      final suffix = r.substring(1); // ".example.com"
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    } else if (host == r) {
      return true;
    }
  }
  return false;
}

String _templateSegment(String seg) {
  if (_digits.hasMatch(seg) ||
      _uuidSegment.hasMatch(seg) ||
      _hex8.hasMatch(seg) ||
      seg.length > 32 ||
      !_safeSegment.hasMatch(seg)) {
    return ':id';
  }
  return seg;
}

/// Path template of [url] (protocol §4d): no scheme/host/query/fragment,
/// id-like segments replaced by `:id`, at most 8 segments (+ `:rest`), at
/// most 128 characters.
String templateRoute(String url) {
  final m = _urlRe.firstMatch(url);
  final path = m != null ? m.group(2)! : url.split(_queryOrFragment).first;
  var segs = path
      .split('/')
      .where((s) => s.isNotEmpty)
      .map(_templateSegment)
      .toList();
  var rest = false;
  if (segs.length > kMaxRouteSegments) {
    segs = segs.sublist(0, kMaxRouteSegments);
    rest = true;
  }
  String build() => '/${<String>[...segs, if (rest) ':rest'].join('/')}';
  var route = build();
  while (route.length > kMaxRouteLength && segs.isNotEmpty) {
    segs.removeLast();
    rest = true;
    route = build();
  }
  return route;
}
