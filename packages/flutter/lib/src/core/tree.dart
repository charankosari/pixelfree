// Screen trees (protocol/README.md §4e). Pure Dart.
//
// The Flutter binding reads render objects into [SourceNode]s; everything
// here is platform independent: which nodes are kept, ids, coordinates and
// hash. Must produce the same output as packages/js-core/src/tree.ts.

import 'dart:convert';
import 'dart:math' as math;

import 'layout.dart' show roundTo;

/// Maximum number of nodes in one `screen_tree`.
const int kMaxTreeNodes = 3000;

/// Allowed `k` values of a tree node.
const Set<String> kTreeKinds = <String>{
  'view',
  'text',
  'image',
  'icon',
  'input',
  'button',
  'switch',
  'scroll',
  'list',
  'other',
};

/// A rectangle in logical px.
class TreeBox {
  const TreeBox(this.x, this.y, this.w, this.h);
  final double x;
  final double y;
  final double w;
  final double h;

  bool contains(double px, double py) =>
      w > 0 && h > 0 && px >= x && py >= y && px <= x + w && py <= y + h;
}

/// Scroll container state: content size and current offset (logical px).
class ScrollInfo {
  const ScrollInfo(this.cw, this.ch, this.sx, this.sy);
  final double cw;
  final double ch;
  final double sx;
  final double sy;
}

/// One node as read from the UI toolkit. [x]/[y] are absolute window
/// coordinates (logical px); colours are `#rrggbbaa`. There is deliberately
/// no field for characters, labels or image sources.
class SourceNode {
  SourceNode(this.k, this.x, this.y, this.w, this.h);

  String k;
  final double x;
  final double y;
  final double w;
  final double h;

  /// Developer id, if the component is registered.
  String? id;
  String? bg;
  String? fg;
  String? bc;
  double r = 0;
  double bw = 0;
  double? fs;
  int? fw;

  /// Text alignment: `l`, `c` or `r`.
  String? ta;

  /// Number of text lines, and the width of the last one (0..1).
  int? ln;
  double? lw;

  /// Opacity 0..1.
  double o = 1;
  ScrollInfo? scroll;

  /// Private: drawn as a hatched block, nothing below it is read.
  bool m = false;
  List<SourceNode> children = <SourceNode>[];

  /// Row number inside a lazy list: keeps ids stable while rows come and go.
  int? key;

  /// The render object, so a tap can be measured against the live view.
  Object? handle;

  /// Deep copy at another position, without live views.
  SourceNode moved(double dx, double dy) => SourceNode(k, x + dx, y + dy, w, h)
    ..id = id
    ..bg = bg
    ..fg = fg
    ..bc = bc
    ..r = r
    ..bw = bw
    ..fs = fs
    ..fw = fw
    ..ta = ta
    ..ln = ln
    ..lw = lw
    ..o = o
    ..scroll = scroll
    ..m = m
    ..key = key
    ..children = <SourceNode>[for (final c in children) c.moved(dx, dy)];

  bool overlaps(SourceNode b) =>
      math.min(x + w, b.x + b.w) - math.max(x, b.x) > 1 &&
      math.min(y + h, b.y + b.h) - math.max(y, b.y) > 1;

  bool covers(SourceNode b) =>
      x <= b.x + 0.5 &&
      y <= b.y + 0.5 &&
      x + w >= b.x + b.w - 0.5 &&
      y + h >= b.y + b.h - 0.5;
}

/// Where a tap landed: node id plus position inside it (0..1).
class TreeHit {
  const TreeHit({
    required this.node,
    required this.nx,
    required this.ny,
    required this.treeHash,
  });
  final String node;
  final double nx;
  final double ny;
  final String treeHash;
}

/// Result of `AnalyticsCore.screenTree`; [sent] is false when the screen
/// looks the same as last time.
class TreeResult {
  const TreeResult(this.hash, {required this.sent});
  final String hash;
  final bool sent;
}

/// Wire nodes plus the live views they came from (never sent).
class BuiltTree {
  BuiltTree(this.viewport, this.nodes, this.handles);

  final Map<String, Object?> viewport;
  final List<Map<String, Object?>> nodes;

  /// Same order as [nodes].
  final List<Object?> handles;

  late final Map<int, List<int>> _children = () {
    final out = <int, List<int>>{};
    for (var i = 1; i < nodes.length; i++) {
      (out[nodes[i]['p']! as int] ??= <int>[]).add(i);
    }
    return out;
  }();

  /// The deepest node containing a window point, measured against the live
  /// views (so it is right at any scroll position). [measure] returns null
  /// for views that no longer exist.
  TreeHit? hit(
      double x, double y, String hash, TreeBox? Function(Object?) measure) {
    var at = 0;
    var box = measure(handles[0]);
    if (box == null || !box.contains(x, y)) return null;
    for (;;) {
      var next = -1;
      for (final i in (_children[at] ?? const <int>[]).reversed) {
        final b = measure(handles[i]);
        if (b != null && b.contains(x, y)) {
          next = i;
          box = b;
          break;
        }
      }
      if (next < 0) break;
      at = next;
    }
    return TreeHit(
      node: nodes[at]['id']! as String,
      nx: roundTo((x - box!.x) / box.w, 4),
      ny: roundTo((y - box.y) / box.h, 4),
      treeHash: hash,
    );
  }
}

/// Lazy lists only build visible rows. This remembers how rows looked when
/// they were on screen, so a list the user has scrolled through can be drawn
/// at its full length.
class RowMemory {
  static const int _maxRows = 100;
  final Expando<_Rows> _lists = Expando<_Rows>();

  /// Returns [attached] (rows with a [SourceNode.key]) plus earlier rows
  /// that are not built now. [contentX]/[contentY] is where the list's
  /// content starts in window coordinates. Another row [count] means other
  /// content: everything remembered is forgotten.
  List<SourceNode> merge(Object list, int? count, double contentX,
      double contentY, List<SourceNode> attached) {
    var rows = _lists[list];
    if (rows == null || rows.count != count) {
      rows = _lists[list] = _Rows(count);
    }
    final now = <int?>{for (final a in attached) a.key};
    final out = <SourceNode>[...attached];
    rows.byKey.forEach((key, row) {
      if (now.contains(key)) return;
      final placed = row.moved(contentX, contentY);
      if (!attached.any((a) => a.overlaps(placed))) out.add(placed);
    });
    for (final a in attached) {
      final key = a.key;
      if (key == null) continue;
      if (rows.byKey.containsKey(key) || rows.byKey.length < _maxRows) {
        rows.byKey[key] = a.moved(-contentX, -contentY);
      }
    }
    out.sort((a, b) => (a.key ?? -1).compareTo(b.key ?? -1));
    return out;
  }
}

class _Rows {
  _Rows(this.count);
  final int? count;
  final Map<int, SourceNode> byKey = <int, SourceNode>{};
}

// 32-bit multiply that is also exact on the web (no 64-bit ints there).
int _mul32(int a, int b) =>
    ((a & 0xffff) * b + ((((a >> 16) * b) & 0xffff) * 0x10000)) & 0xffffffff;

String _hex8(int v) => v.toRadixString(16).padLeft(8, '0');

String fnv1a32(String s) {
  var h = 0x811c9dc5;
  for (final c in s.codeUnits) {
    h = _mul32(h ^ c, 0x01000193);
  }
  return _hex8(h);
}

/// FNV-1a 64 of an ASCII string.
String fnv1a64(String s) {
  var hi = 0xcbf29ce4;
  var lo = 0x84222325;
  for (final c in s.codeUnits) {
    lo = (lo ^ c) & 0xffffffff;
    // × 0x100000001b3 = × 0x1b3 + (× 2^40)
    final l = lo * 0x1b3;
    hi = (_mul32(hi, 0x1b3) +
            l ~/ 0x100000000 +
            (((lo & 0xffffff) * 256) & 0xffffffff)) &
        0xffffffff;
    lo = l & 0xffffffff;
  }
  return _hex8(hi) + _hex8(lo);
}

const List<String> _hashKeys = <String>[
  'id', 'p', 'k', 'x', 'y', 'w', 'h', 'bg', 'fg', 'bc', 'r', 'bw', //
  'fs', 'fw', 'ta', 'ln', 'lw', 'o', 'cw', 'ch', 'm',
];

/// Whole numbers as ints, so they are written without a decimal point.
Object? _plain(Object? v) =>
    v is double && v.isFinite && v == v.truncateToDouble() ? v.toInt() : v;

/// Hash of viewport + nodes in a fixed key order, without scroll offsets.
String treeHash(
    Map<String, Object?> viewport, List<Map<String, Object?>> nodes) {
  return fnv1a64(jsonEncode(<String, Object?>{
    'viewport': <String, Object?>{
      'w': _plain(viewport['w']),
      'h': _plain(viewport['h']),
    },
    'nodes': <Object?>[
      for (final n in nodes)
        <String, Object?>{
          for (final k in _hashKeys)
            if (n[k] != null) k: _plain(n[k]),
        },
    ],
  }));
}

bool _visible(String? c) => c != null && !c.endsWith('00');

/// Does [n] (or a descendant) paint an opaque background over all of [area]?
bool _hides(SourceNode n, SourceNode area, [int depth = 0]) {
  if (n.o < 1 || !n.covers(area)) return false;
  if (n.bg != null && n.bg!.endsWith('ff') && n.r <= 0) return true;
  return depth < 12 &&
      n.scroll == null &&
      n.children.any((c) => _hides(c, area, depth + 1));
}

BuiltTree buildTree(SourceNode root, double width, double height) {
  final b = _Builder(root);
  b.visit(root, -1, root.x, root.y, '${root.k}#0', false);
  return BuiltTree(
    <String, Object?>{
      'w': _plain(roundTo(width, 1)),
      'h': _plain(roundTo(height, 1)),
    },
    b.nodes,
    b.handles,
  );
}

class _Builder {
  _Builder(this.root);

  final SourceNode root;
  final List<Map<String, Object?>> nodes = <Map<String, Object?>>[];
  final List<Object?> handles = <Object?>[];
  final Map<String, int> _used = <String, int>{};

  String _unique(String id) {
    final n = (_used[id] ?? 0) + 1;
    _used[id] = n;
    if (n == 1) return id;
    return '${id.length > 120 ? id.substring(0, 120) : id}:$n';
  }

  void _visitAll(List<SourceNode> list, int parent, double ox, double oy,
      String path, bool scrolls) {
    final count = <String, int>{};
    final paths = <String>[
      for (final c in list)
        () {
          final n = count[c.k] ?? 0;
          count[c.k] = n + 1;
          return c.key != null ? '$path/${c.k}@${c.key}' : '$path/${c.k}#$n';
        }(),
    ];
    for (var i = 0; i < list.length; i++) {
      final c = list[i];
      // A screen under another one is still mounted: skip it.
      var hidden = false;
      if (c.w > 0 && c.h > 0) {
        for (var j = i + 1; j < list.length && !hidden; j++) {
          hidden = _hides(list[j], c);
        }
      }
      if (!hidden) visit(c, parent, ox, oy, paths[i], scrolls);
    }
  }

  void visit(SourceNode s, int parent, double ox, double oy, String path,
      bool scrolls) {
    if (nodes.length >= kMaxTreeNodes || s.o == 0) return;
    final leaf = s.m || s.k == 'text' || s.k == 'image' || s.k == 'icon';
    final kids = leaf ? const <SourceNode>[] : s.children;
    final border = s.bw > 0 && _visible(s.bc);
    if (parent >= 0) {
      if (!(s.w > 0 && s.h > 0)) {
        return _visitAll(kids, parent, ox, oy, path, scrolls);
      }
      // Outside the window and not reachable by scrolling.
      if (!scrolls &&
          (s.x >= root.x + root.w ||
              s.y >= root.y + root.h ||
              s.x + s.w <= root.x ||
              s.y + s.h <= root.y)) {
        return;
      }
      final plain = s.k == 'view' &&
          s.id == null &&
          s.scroll == null &&
          !s.m &&
          !_visible(s.bg) &&
          !border &&
          s.o == 1;
      if (plain && kids.isEmpty) return;
      // The invisible wrapper a scroll container puts around its content.
      final content = nodes[parent]['cw'] as num?;
      if (plain && content != null && (s.w - content).abs() < 1) {
        return _visitAll(kids, parent, ox, oy, path, scrolls);
      }
      if (plain && kids.length == 1 && kids[0].covers(s) && s.covers(kids[0])) {
        return _visitAll(kids, parent, ox, oy, path, scrolls);
      }
    }
    final index = nodes.length;
    Object? num1(double v) => _plain(roundTo(v, 1));
    final n = <String, Object?>{
      'id': _unique(s.id ?? 'a:${fnv1a32(path)}'),
      'p': parent,
      'k': s.k,
      'x': num1(s.x - ox),
      'y': num1(s.y - oy),
      'w': num1(s.w),
      'h': num1(s.h),
    };
    if (_visible(s.bg)) n['bg'] = s.bg;
    if (border) {
      n['bc'] = s.bc;
      n['bw'] = num1(s.bw);
    }
    if (s.r > 0) n['r'] = num1(math.min(s.r, math.min(s.w / 2, s.h / 2)));
    if (s.o < 1) n['o'] = _plain(roundTo(math.max(0, s.o), 2));
    if (s.m) {
      n['m'] = true;
    } else if (s.k == 'text') {
      if (_visible(s.fg)) n['fg'] = s.fg;
      if (s.fs != null && s.fs! > 0) n['fs'] = num1(s.fs!);
      if (s.fw != null) n['fw'] = s.fw!.clamp(100, 900);
      if (s.ta != null) n['ta'] = s.ta;
      if (s.ln != null) n['ln'] = math.max(0, s.ln!);
      if (s.lw != null) {
        n['lw'] = _plain(roundTo(s.lw!.clamp(0.0, 1.0), 2));
      }
    }
    final sc = s.m ? null : s.scroll;
    if (sc != null) {
      n['cw'] = num1(math.max(sc.cw, 0));
      n['ch'] = num1(math.max(sc.ch, 0));
      n['sx'] = num1(sc.sx);
      n['sy'] = num1(sc.sy);
    }
    nodes.add(n);
    handles.add(s.handle);
    _visitAll(kids, index, s.x - (sc?.sx ?? 0), s.y - (sc?.sy ?? 0), path,
        scrolls || sc != null);
  }
}
