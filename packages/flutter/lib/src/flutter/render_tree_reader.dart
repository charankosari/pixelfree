import 'dart:math' as math;

import 'package:flutter/material.dart' show MaterialInkController;
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import '../core/tree.dart';

/// Anything inside is never looked at: screen previews show a hatched block
/// instead. Text inputs are always hidden, without this.
class PixelfreePrivate extends SingleChildRenderObjectWidget {
  const PixelfreePrivate({super.key, required Widget super.child});

  @override
  RenderObject createRenderObject(BuildContext context) =>
      RenderPixelfreePrivate();
}

/// Render object of [PixelfreePrivate]. Package-internal.
class RenderPixelfreePrivate extends RenderProxyBox {}

/// Gives the subtree a developer id in the screen tree. Package-internal
/// (placed by `PixelfreeNode`).
class NodeMarker extends SingleChildRenderObjectWidget {
  const NodeMarker({
    super.key,
    required this.id,
    required this.kind,
    required Widget super.child,
  });

  final String id;
  final String kind;

  @override
  RenderNodeMarker createRenderObject(BuildContext context) =>
      RenderNodeMarker(id, kind);

  @override
  void updateRenderObject(BuildContext context, RenderNodeMarker renderObject) {
    renderObject
      ..id = id
      ..kind = kind;
  }
}

/// Render object of [NodeMarker].
class RenderNodeMarker extends RenderProxyBox {
  RenderNodeMarker(this.id, this.kind);
  String id;
  String kind;
}

String _hex(Color c) {
  final v = c.toARGB32();
  String two(int n) => (n & 0xff).toRadixString(16).padLeft(2, '0');
  return '#${two(v >> 16)}${two(v >> 8)}${two(v)}${two(v >> 24)}';
}

const double _iconMax = 32;

/// Reads Flutter's render tree into protocol §4e source nodes: boxes,
/// colours, radii and font metrics. Characters, semantics labels and image
/// contents are never taken from it.
class RenderTreeReader {
  final RowMemory _rows = RowMemory();
  int _sliver = 0;

  SourceNode? read(RenderView view) {
    final size = view.size;
    _sliver = 0;
    return SourceNode('view', 0, 0, size.width, size.height)
      ..handle = view
      ..children = _childrenOf(view, Matrix4.identity());
  }

  /// Current window box of a node's handle, or null when it is gone.
  static TreeBox? box(Object? handle) {
    if (handle is RenderView) {
      return TreeBox(0, 0, handle.size.width, handle.size.height);
    }
    if (handle is! RenderBox || !handle.attached || !handle.hasSize) {
      return null;
    }
    return _rect(handle, handle.getTransformTo(null));
  }

  /// Current scroll offset (x, y) of a scroll container, or null.
  static (double, double)? offset(Object? handle) {
    if (handle is! RenderBox || !handle.attached || !handle.hasSize) {
      return null;
    }
    final s = _scrollOf(handle);
    return s == null ? null : (s.sx, s.sy);
  }

  static TreeBox _rect(RenderBox b, Matrix4 m) {
    final r = MatrixUtils.transformRect(m, Offset.zero & b.size);
    return TreeBox(r.left, r.top, r.width, r.height);
  }

  List<SourceNode> _childrenOf(RenderObject parent, Matrix4 m) {
    final out = <SourceNode>[];
    void visit(RenderObject child) {
      final cm = m.clone();
      if (parent is! RenderView) parent.applyPaintTransform(child, cm);
      _node(child, cm, out);
    }

    // The semantics walk leaves out what is not on stage (covered routes,
    // hidden tabs, Offstage). These few hide semantics but are still painted.
    if (parent is RenderExcludeSemantics ||
        parent is RenderIgnorePointer ||
        parent is RenderAbsorbPointer) {
      parent.visitChildren(visit);
    } else {
      parent.visitChildrenForSemantics(visit);
    }
    return out;
  }

  void _node(RenderObject ro, Matrix4 m, List<SourceNode> out) {
    if (ro is RenderSliver) {
      out.addAll(_sliverChildren(ro, m));
      return;
    }
    if (ro is! RenderBox || !ro.hasSize) {
      out.addAll(_childrenOf(ro, m));
      return;
    }
    final b = _rect(ro, m);
    final n = SourceNode('view', b.x, b.y, b.w, b.h)..handle = ro;
    if (!b.x.isFinite || !b.y.isFinite || !b.w.isFinite || !b.h.isFinite) {
      return;
    }

    if (ro is RenderEditable) {
      out.add(n
        ..k = 'input'
        ..m = true);
      return;
    }
    if (ro is RenderPixelfreePrivate || ro is PlatformViewRenderBox) {
      out.add(n
        ..k = 'other'
        ..m = true);
      return;
    }
    if (ro is RenderParagraph) {
      _text(ro, n);
      out.add(n);
      return;
    }
    if (ro is RenderImage) {
      if (ro.image != null) out.add(n..k = _pictureKind(b));
      return;
    }
    if (ro is TextureBox) {
      out.add(n..k = 'image');
      return;
    }

    _paint(ro, n);
    if (ro is RenderNodeMarker) {
      n.id = ro.id;
      switch (ro.kind) {
        case 'button':
        case 'list':
          n.k = ro.kind;
        case 'input':
          out.add(n
            ..k = 'input'
            ..m = true);
          return;
      }
    } else if (ro is RenderSemanticsGestureHandler) {
      if (ro.onTap != null) n.k = 'button';
    } else if (ro is RenderSemanticsAnnotations) {
      final p = ro.properties;
      if (p.checked != null || p.toggled != null) {
        n.k = 'switch';
      } else if (p.button ?? false) {
        n.k = 'button';
      }
    }

    if (ro is RenderAbstractViewport) {
      final s = _scrollOf(ro);
      if (s != null && (s.cw > b.w + 1 || s.ch > b.h + 1)) {
        n.scroll = s;
        n.k = ro is RenderViewportBase ? 'list' : 'scroll';
      }
      _viewport.add(n);
      n.children = _childrenOf(ro, m);
      _viewport.removeLast();
    } else {
      n.children = _childrenOf(ro, m);
    }
    // Something drawn by hand: what it looks like is unknown, so only its
    // place is shown.
    if (ro is RenderCustomPaint &&
        n.k == 'view' &&
        n.children.isEmpty &&
        ro.painter != null) {
      n.k = 'other';
    }
    out.add(n);
  }

  static String _pictureKind(TreeBox b) =>
      math.min(b.w, b.h) <= _iconMax ? 'icon' : 'image';

  // ---- scrolling ----------------------------------------------------------

  /// Scroll containers being read, innermost last.
  final List<SourceNode> _viewport = <SourceNode>[];

  static ScrollInfo? _scrollOf(RenderBox viewport) {
    if (viewport is! RenderAbstractViewport) return null;
    try {
      // `SingleChildScrollView`'s viewport is private but has the same getters.
      final dynamic v = viewport;
      final position = v.offset;
      final direction = v.axisDirection as AxisDirection;
      if (position is! ScrollPosition || !position.hasContentDimensions) {
        return null;
      }
      final size = viewport.size;
      final max = position.maxScrollExtent;
      final min = position.minScrollExtent;
      if (!max.isFinite || !min.isFinite) return null;
      final length = math.max(0.0, max - min);
      // Distance from the visual start, also for reversed lists (chats).
      var at = (position.pixels - min).clamp(0.0, length);
      if (axisDirectionIsReversed(direction)) at = length - at;
      return axisDirectionToAxis(direction) == Axis.vertical
          ? ScrollInfo(size.width, size.height + length, 0, at)
          : ScrollInfo(size.width + length, size.height, at, 0);
    } catch (_) {
      return null;
    }
  }

  List<SourceNode> _sliverChildren(RenderSliver sliver, Matrix4 m) {
    if (sliver is! RenderSliverMultiBoxAdaptor) return _childrenOf(sliver, m);
    final base = 100000 * _sliver++;
    final attached = <SourceNode>[];
    for (var c = sliver.firstChild; c != null; c = sliver.childAfter(c)) {
      final cm = m.clone();
      sliver.applyPaintTransform(c, cm);
      final row = <SourceNode>[];
      _node(c, cm, row);
      for (final r in row) {
        r.key = base + sliver.indexOf(c);
        attached.add(r);
      }
    }
    final list = _viewport.isEmpty ? null : _viewport.last;
    final s = list?.scroll;
    if (list == null || s == null) return attached;
    return _rows.merge(
        sliver, _rowCount(sliver), list.x - s.sx, list.y - s.sy, attached);
  }

  static int? _rowCount(RenderSliverMultiBoxAdaptor sliver) {
    try {
      // ignore: invalid_use_of_protected_member
      final manager = sliver.childManager;
      return manager is SliverMultiBoxAdaptorElement
          ? (manager.widget as SliverMultiBoxAdaptorWidget)
              .delegate
              .estimatedChildCount
          : null;
    } catch (_) {
      return null;
    }
  }

  // ---- text ---------------------------------------------------------------

  static TextStyle? _styleOf(InlineSpan span) {
    final style = span.style;
    if (style?.color != null && style?.fontSize != null) return style;
    if (span is TextSpan) {
      for (final c in span.children ?? const <InlineSpan>[]) {
        final s = _styleOf(c);
        if (s != null) return style == null ? s : style.merge(s);
      }
    }
    return style;
  }

  static void _text(RenderParagraph p, SourceNode n) {
    final style = _styleOf(p.text);
    if ((style?.fontFamily ?? '').toLowerCase().contains('icon')) {
      n.k = 'icon';
      return;
    }
    n.k = 'text';
    n.fg = _hex(
        style?.foreground?.color ?? style?.color ?? const Color(0xFF000000));
    n.fs = p.textScaler.scale(style?.fontSize ?? 14);
    n.fw = style?.fontWeight?.value ?? 400;
    n.ta = switch (p.textAlign) {
      TextAlign.center => 'c',
      TextAlign.right => 'r',
      TextAlign.left || TextAlign.justify => 'l',
      TextAlign.start => p.textDirection == TextDirection.rtl ? 'r' : 'l',
      TextAlign.end => p.textDirection == TextDirection.rtl ? 'l' : 'r',
    };
    // Only the length of the text is needed, to ask for its line boxes.
    final length = p.text.toPlainText(includeSemanticsLabels: false).length;
    final rows = <Rect>[];
    for (final b in p.getBoxesForSelection(
        TextSelection(baseOffset: 0, extentOffset: length))) {
      final r = b.toRect();
      if (r.width <= 0) continue;
      if (rows.isNotEmpty &&
          r.top < rows.last.bottom - 2 &&
          r.bottom > rows.last.top + 2) {
        rows[rows.length - 1] = rows.last.expandToInclude(r);
      } else {
        rows.add(r);
      }
    }
    n.ln = math.max(1, rows.length);
    if (rows.isNotEmpty && p.size.width > 0) {
      n.lw = rows.last.width / p.size.width;
    }
  }

  // ---- colours ------------------------------------------------------------

  /// Render classes that have a `color` getter (`ColoredBox`'s is private).
  static final Map<Type, bool> _hasColor = <Type, bool>{};

  static void _paint(RenderBox ro, SourceNode n) {
    if (ro is RenderOpacity) {
      n.o = ro.opacity;
    } else if (ro is RenderAnimatedOpacity) {
      n.o = ro.opacity.value;
    } else if (ro is RenderDecoratedBox) {
      _decoration(ro.decoration, ro, n);
    } else if (ro is RenderPhysicalModel) {
      n.bg = _hex(ro.color);
      if (ro.shape == BoxShape.circle) {
        n.r = math.min(n.w, n.h) / 2;
      } else {
        n.r = ro.borderRadius?.topLeft.x ?? 0;
      }
    } else if (ro is RenderPhysicalShape) {
      n.bg = _hex(ro.color);
      final clipper = ro.clipper;
      if (clipper is ShapeBorderClipper) _shape(clipper.shape, ro, n);
    } else if (ro is RenderProxyBoxWithHitTestBehavior &&
        ro is! MaterialInkController &&
        (_hasColor[ro.runtimeType] ?? true)) {
      try {
        final dynamic c = (ro as dynamic).color;
        _hasColor[ro.runtimeType] = true;
        if (c is Color) n.bg = _hex(c);
      } catch (_) {
        _hasColor[ro.runtimeType] = false;
      }
    }
  }

  static void _decoration(Decoration d, RenderBox ro, SourceNode n) {
    if (d is BoxDecoration) {
      final c = d.color ?? _gradient(d.gradient);
      if (c != null) n.bg = _hex(c);
      if (d.shape == BoxShape.circle) {
        n.r = math.min(n.w, n.h) / 2;
      } else {
        n.r = d.borderRadius?.resolve(TextDirection.ltr).topLeft.x ?? 0;
      }
      final b = d.border;
      // Only a full frame: single lines would be drawn as boxes.
      if (b != null && b.isUniform) _side(b.top, n);
      if (d.image != null && c == null) n.bg = '#00000014';
    } else if (d is ShapeDecoration) {
      final c = d.color ?? _gradient(d.gradient);
      if (c != null) n.bg = _hex(c);
      _shape(d.shape, ro, n);
    }
  }

  static Color? _gradient(Gradient? g) =>
      g == null || g.colors.isEmpty ? null : g.colors.first;

  static void _side(BorderSide s, SourceNode n) {
    if (s.style == BorderStyle.none) return;
    n.bc = _hex(s.color);
    n.bw = math.max(s.width, 0.5);
  }

  static void _shape(ShapeBorder s, RenderBox ro, SourceNode n) {
    if (s is OutlinedBorder) _side(s.side, n);
    if (s is RoundedRectangleBorder) {
      n.r = s.borderRadius.resolve(TextDirection.ltr).topLeft.x;
    } else if (s is RoundedSuperellipseBorder) {
      n.r = s.borderRadius.resolve(TextDirection.ltr).topLeft.x;
    } else if (s is ContinuousRectangleBorder) {
      n.r = s.borderRadius.resolve(TextDirection.ltr).topLeft.x / 2;
    } else if (s is StadiumBorder || s is CircleBorder) {
      n.r = math.min(n.w, n.h) / 2;
    }
  }
}
