import 'package:app_analytics/app_analytics_core.dart';
import 'package:test/test.dart';

const _id = '0b8a4a6e-1d2c-4f5e-8a9b-0c1d2e3f4a5b';
const _sid = '1b8a4a6e-1d2c-4f5e-8a9b-0c1d2e3f4a5b';

Map<String, Object?> _base(String type, [Map<String, Object?> extra = const {}]) =>
    <String, Object?>{
      'id': _id,
      'type': type,
      'session_id': _sid,
      'seq': 1,
      'ts': 1764590400000,
      'purpose': type == 'error_summary' ? 'diagnostics' : 'analytics',
      ...extra,
    };

void main() {
  group('validateEvent accepts', () {
    test('session_start', () => expect(validateEvent(_base('session_start')), isNull));
    test('screen_view with all optionals', () {
      expect(
          validateEvent(_base('screen_view', {
            'screen_id': 'product/detail:v2',
            'prev_screen_id': 'home',
            'layout_id': 'product_v1',
            'sensitive': true,
          })),
          isNull);
    });
    test('tap with coordinates on the edges', () {
      expect(validateEvent(_base('tap', {'target_id': 'buy', 'x': 0, 'y': 1.0})), isNull);
    });
    test('scroll_summary', () {
      expect(
          validateEvent(_base('scroll_summary',
              {'target_id': 'list', 'max_offset_y': 420.5, 'duration_ms': 0})),
          isNull);
    });
    test('custom with 20 mixed props', () {
      final props = <String, Object?>{
        for (var i = 0; i < 17; i++) 'p$i': i,
        'flag': true,
        'none': null,
        'label': 'x' * 128,
      };
      expect(validateEvent(_base('custom', {'name': 'add_to_cart', 'props': props})), isNull);
    });
    test('prop string of 128 code points incl. astral chars', () {
      // 128 emoji = 256 UTF-16 units but 128 code points.
      final s = '\u{1F600}' * 128;
      expect(validateProps(<String, Object?>{'emoji': s}), isNull);
    });
    test('error_summary', () {
      expect(
          validateEvent(_base('error_summary', {'error_type': 'TypeError', 'handled': false})),
          isNull);
    });
    test('app_background', () {
      expect(validateEvent(_base('app_background', {'foreground_ms': 0})), isNull);
    });
  });

  group('validateEvent rejects', () {
    final cases = <String, Map<String, Object?>>{
      'unknown type': _base('swipe'),
      'unknown field': _base('session_start', {'email': 'a@b.c'}),
      'bad id': {..._base('session_start'), 'id': 'nope'},
      'seq 0': {..._base('session_start'), 'seq': 0},
      'ts too small': {..._base('session_start'), 'ts': 1000},
      'ts double': {..._base('session_start'), 'ts': 1764590400000.5},
      'bad purpose': {..._base('session_start'), 'purpose': 'marketing'},
      'screen_view without screen_id': _base('screen_view'),
      'screen id with space': _base('screen_view', {'screen_id': 'has space'}),
      'screen id too long': _base('screen_view', {'screen_id': 'a' * 129}),
      'screen id with query': _base('screen_view', {'screen_id': '/p?id=4'}),
      'tap without target': _base('tap'),
      'x out of range': _base('tap', {'target_id': 't', 'x': 1.5, 'y': 0.5}),
      'y negative': _base('tap', {'target_id': 't', 'x': 0.5, 'y': -0.1}),
      'x without y': _base('tap', {'target_id': 't', 'x': 0.5}),
      'y without x': _base('tap', {'target_id': 't', 'y': 0.5}),
      'x NaN': _base('tap', {'target_id': 't', 'x': double.nan, 'y': 0.5}),
      'negative max_offset_y':
          _base('scroll_summary', {'target_id': 't', 'max_offset_y': -1, 'duration_ms': 1}),
      'non-int duration':
          _base('scroll_summary', {'target_id': 't', 'max_offset_y': 1, 'duration_ms': 1.5}),
      'custom without name': _base('custom'),
      'bad name (space)': _base('custom', {'name': 'Bad Name'}),
      'name starts with digit': _base('custom', {'name': '1abc'}),
      'name too long': _base('custom', {'name': 'a' * 65}),
      'nested prop': _base('custom', {
        'name': 'n',
        'props': {
          'a': {'b': 1}
        }
      }),
      'list prop': _base('custom', {
        'name': 'n',
        'props': {
          'a': [1]
        }
      }),
      'long prop string': _base('custom', {
        'name': 'n',
        'props': {'note': 'x' * 129}
      }),
      'too many props': _base('custom', {
        'name': 'n',
        'props': {for (var i = 1; i <= 21; i++) 'p$i': 1}
      }),
      'bad prop key': _base('custom', {
        'name': 'n',
        'props': {'Bad-Key': 1}
      }),
      'infinite prop': _base('custom', {
        'name': 'n',
        'props': {'v': double.infinity}
      }),
      'error_summary w/o handled': _base('error_summary', {'error_type': 'E'}),
      'error_summary empty type': _base('error_summary', {'error_type': '', 'handled': true}),
      'error_summary long type': _base('error_summary', {'error_type': 'E' * 129, 'handled': true}),
      'error_summary analytics purpose': {
        ..._base('error_summary', {'error_type': 'E', 'handled': true}),
        'purpose': 'analytics'
      },
      'app_background without foreground_ms': _base('app_background'),
      'present null': _base('screen_view', {'screen_id': 'a', 'layout_id': null}),
    };
    cases.forEach((name, event) {
      test(name, () => expect(validateEvent(event), isNotNull));
    });
  });

  group('helpers', () {
    test('isIdentifier', () {
      expect(isIdentifier('checkout/payment:v1-a_b.c'), isTrue);
      expect(isIdentifier(''), isFalse);
      expect(isIdentifier('a b'), isFalse);
      expect(isIdentifier('line\n'), isFalse);
    });
    test('isEventName', () {
      expect(isEventName('purchase_completed'), isTrue);
      expect(isEventName('Purchase'), isFalse);
      expect(isEventName('a' * 64), isTrue);
      expect(isEventName('a' * 65), isFalse);
    });
    test('RandomIdGenerator produces v4 UUIDs', () {
      final gen = RandomIdGenerator();
      final ids = {for (var i = 0; i < 1000; i++) gen.newId()};
      expect(ids.length, 1000);
      for (final id in ids) {
        expect(isUuid(id), isTrue);
        expect(id[14], '4');
        expect('89ab'.contains(id[19]), isTrue);
      }
    });
  });
}
