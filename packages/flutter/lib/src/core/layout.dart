// Layout keyframe primitives (protocol/README.md §4b). Pure Dart.

/// Allowed `kind` values of a layout node (`$defs/layout_node`).
const Set<String> kLayoutNodeKinds = <String>{
  'button',
  'text',
  'image',
  'input',
  'list',
  'card',
  'container',
  'other',
};

/// Maximum number of nodes in one `layout_keyframe`.
const int kMaxLayoutNodes = 200;

/// Maximum viewport dimension (logical px).
const double kMaxViewportDimension = 10000;

/// One developer-registered component of the current screen.
///
/// [x], [y] are the top-left corner and [w], [h] the size, all in window
/// coordinates **normalized by the viewport** (x / viewport width, …).
/// Never carries text, labels, images or pixels — only geometry, a stable
/// [id] (the same id used for taps) and a coarse [kind].
class LayoutNode {
  const LayoutNode({
    required this.id,
    required this.kind,
    required this.x,
    required this.y,
    required this.w,
    required this.h,
  });

  /// `^[A-Za-z0-9_.:/-]{1,128}$`.
  final String id;

  /// One of [kLayoutNodeKinds].
  final String kind;
  final double x;
  final double y;
  final double w;
  final double h;

  Map<String, Object?> toJson() => <String, Object?>{
        'id': id,
        'kind': kind,
        'x': x,
        'y': y,
        'w': w,
        'h': h,
      };

  @override
  bool operator ==(Object other) =>
      other is LayoutNode &&
      other.id == id &&
      other.kind == kind &&
      other.x == x &&
      other.y == y &&
      other.w == w &&
      other.h == h;

  @override
  int get hashCode => Object.hash(id, kind, x, y, w, h);

  @override
  String toString() => 'LayoutNode($id, $kind, $x, $y, $w, $h)';
}

/// Rounds [v] to [decimals] places as `round(v * 10^n) / 10^n`, with the
/// tie-breaking of JavaScript's `Math.round` (halves towards +∞) so every SDK
/// produces identical values. Non-finite values are returned unchanged (and
/// then fail validation).
double roundTo(double v, int decimals) {
  if (!v.isFinite) return v;
  var f = 1.0;
  for (var i = 0; i < decimals; i++) {
    f *= 10;
  }
  final scaled = v * f;
  if (!scaled.isFinite) return v;
  var r = scaled.roundToDouble(); // halves away from zero
  if (scaled < 0 && r - scaled == -0.5) r += 1; // JS: -2.5 -> -2
  if (r == 0) return 0.0; // normalize -0.0
  return r / f;
}
