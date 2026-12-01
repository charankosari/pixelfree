import 'dart:math';

const int kBackoffBaseMs = 1000;
const int kBackoffMaxMs = 5 * 60 * 1000;
const int kDefaultRetryAfterMs = 60 * 1000;

/// Exponential backoff with "equal jitter" for the [attempt]-th consecutive
/// failure (1-based): nominal delay is 1s, 2s, 4s … capped at 5 min, and the
/// returned value is uniformly distributed in `[nominal / 2, nominal]`.
int computeBackoffMs(int attempt, Random random) {
  final exp = attempt < 1 ? 0 : (attempt - 1 > 20 ? 20 : attempt - 1);
  final nominal = min(kBackoffMaxMs, kBackoffBaseMs * (1 << exp));
  final half = nominal ~/ 2;
  return half + random.nextInt(nominal - half + 1);
}
