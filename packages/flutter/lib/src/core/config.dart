/// Static SDK configuration.
class AnalyticsConfig {
  const AnalyticsConfig({
    required this.projectKey,
    required this.endpoint,
    required this.appVersion,
    this.appBuild,
    this.flushAt = 200,
    this.flushIntervalMs = 60000,
    this.sendOnBackground = true,
    this.maxQueueSize = 1000,
    this.maxBatchSize = 500,
    this.sessionTimeoutMs = 1800000,
    this.sensitiveScreens = const <String>{},
    this.networkHosts = const <String>[],
    this.debug = false,
  });

  /// Public project key, e.g. `pk_live_abc123`. Sent as `X-Project-Key`.
  final String projectKey;

  /// Base URL of the ingestion service, e.g. `https://ingest.example.com`.
  /// Batches are POSTed to `{endpoint}/v1/events/batch`.
  final String endpoint;

  /// Host app version (`app.version`, ≤ 32 chars).
  final String appVersion;

  /// Host app build number (`app.build`, ≤ 32 chars). Optional.
  final String? appBuild;

  /// Send early once the queue holds at least this many events.
  final int flushAt;

  /// Everything captured in this time goes out as one upload. `0` disables
  /// the timer (tests).
  /// The same timer also drives backed-off retries.
  final int flushIntervalMs;

  /// Send what is queued when the app is closed or sent to the background.
  ///
  /// With false it is only saved on the device and sent the next time the app
  /// is opened: one upload less per visit, but the last minute of users who
  /// never come back is never received.
  final bool sendOnBackground;

  /// Maximum queued events; on overflow the oldest are dropped.
  final int maxQueueSize;

  /// Maximum events per batch (protocol hard limit: 500).
  final int maxBatchSize;

  /// Background time after which foregrounding starts a new session.
  final int sessionTimeoutMs;

  /// Screen ids on which taps/scrolls are dropped and `screen_view` is
  /// marked `sensitive: true`.
  final Set<String> sensitiveScreens;

  /// Hosts whose HTTP requests may be summarized as `request_summary`
  /// (protocol §4d): an exact host (`api.example.com`) or `*.example.com`
  /// for subdomains (not the apex). Empty (default) ⇒ no request is ever
  /// recorded. Requests also need `diagnostics` consent.
  final List<String> networkHosts;

  /// Log SDK-internal problems (never event payloads) via the logger.
  final bool debug;

  AnalyticsConfig copyWith({
    String? projectKey,
    String? endpoint,
    String? appVersion,
    String? appBuild,
    int? flushAt,
    int? flushIntervalMs,
    bool? sendOnBackground,
    int? maxQueueSize,
    int? maxBatchSize,
    int? sessionTimeoutMs,
    Set<String>? sensitiveScreens,
    List<String>? networkHosts,
    bool? debug,
  }) =>
      AnalyticsConfig(
        projectKey: projectKey ?? this.projectKey,
        endpoint: endpoint ?? this.endpoint,
        appVersion: appVersion ?? this.appVersion,
        appBuild: appBuild ?? this.appBuild,
        flushAt: flushAt ?? this.flushAt,
        flushIntervalMs: flushIntervalMs ?? this.flushIntervalMs,
        sendOnBackground: sendOnBackground ?? this.sendOnBackground,
        maxQueueSize: maxQueueSize ?? this.maxQueueSize,
        maxBatchSize: maxBatchSize ?? this.maxBatchSize,
        sessionTimeoutMs: sessionTimeoutMs ?? this.sessionTimeoutMs,
        sensitiveScreens: sensitiveScreens ?? this.sensitiveScreens,
        networkHosts: networkHosts ?? this.networkHosts,
        debug: debug ?? this.debug,
      );
}
