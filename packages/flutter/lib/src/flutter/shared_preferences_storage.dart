import 'package:shared_preferences/shared_preferences.dart';

import '../core/interfaces.dart';

/// [KeyValueStorage] backed by `shared_preferences`. Holds only the consent
/// decision and the random `anon_id` — never event data.
class SharedPreferencesStorage implements KeyValueStorage {
  SharedPreferencesStorage();

  Future<SharedPreferences>? _prefs;

  Future<SharedPreferences> get _instance =>
      _prefs ??= SharedPreferences.getInstance();

  @override
  Future<String?> get(String key) async => (await _instance).getString(key);

  @override
  Future<void> set(String key, String value) async {
    await (await _instance).setString(key, value);
  }

  @override
  Future<void> remove(String key) async {
    await (await _instance).remove(key);
  }
}
