import 'dart:convert';

/// Per-purpose consent (see protocol/consent.md). All purposes default to
/// `false`: nothing is captured, stored or sent until the host app grants.
class Consent {
  const Consent({
    this.analytics = false,
    this.diagnostics = false,
    this.replay = false,
  });

  /// Everything off (the default state).
  static const Consent none = Consent();

  /// Lifecycle, sessions, screen views, taps (no coordinates), scrolls,
  /// custom events.
  final bool analytics;

  /// `error_summary` events.
  final bool diagnostics;

  /// Tap coordinates and `layout_keyframe` events. Has no effect unless
  /// [analytics] is also granted.
  final bool replay;

  /// `replay` only counts when `analytics` is granted too.
  bool get effectiveReplay => analytics && replay;

  bool get any => analytics || diagnostics || replay;

  Map<String, bool> toJson() => <String, bool>{
        'analytics': analytics,
        'diagnostics': diagnostics,
        'replay': replay,
      };

  String encode() => jsonEncode(toJson());

  /// Tolerant decoder: anything malformed decodes to [Consent.none].
  static Consent decode(String? raw) {
    if (raw == null) return none;
    try {
      final m = jsonDecode(raw);
      if (m is! Map) return none;
      return Consent(
        analytics: m['analytics'] == true,
        diagnostics: m['diagnostics'] == true,
        replay: m['replay'] == true,
      );
    } catch (_) {
      return none;
    }
  }

  @override
  bool operator ==(Object other) =>
      other is Consent &&
      other.analytics == analytics &&
      other.diagnostics == diagnostics &&
      other.replay == replay;

  @override
  int get hashCode => Object.hash(analytics, diagnostics, replay);

  @override
  String toString() =>
      'Consent(analytics: $analytics, diagnostics: $diagnostics, replay: $replay)';
}
