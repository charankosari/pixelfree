// Bounded event queue. The core persists it (protocol section 7.6) through
// [EventQueue.toJson] / [EventQueue.restoreFront] so unsent events survive
// process death.

/// One queued event plus the identity it was captured under.
class QueuedEvent {
  QueuedEvent(this.event, this.anonId);

  /// The fully-built, validated event map. Mutated only to strip x/y on
  /// replay revoke.
  final Map<String, Object?> event;

  /// `anon_id` at capture time. A batch never mixes anon ids.
  final String anonId;

  /// Assigned when the event is first put into a batch; kept across retries
  /// so the same `batch_id` is resent.
  String? batchId;

  String get purpose => event['purpose'] as String;
  String get type => event['type'] as String;
}

/// A batch taken from the head of the queue.
class PendingBatch {
  PendingBatch(this.batchId, this.anonId, this.entries);

  final String batchId;
  final String anonId;
  final List<QueuedEvent> entries;
}

/// Version of the persisted queue format.
const int kQueueFormat = 1;

class EventQueue {
  final List<QueuedEvent> _items = <QueuedEvent>[];

  int get length => _items.length;
  bool get isEmpty => _items.isEmpty;
  Iterable<QueuedEvent> get items => _items;

  /// Appends [e]; if the queue exceeds [maxSize], drops from the head
  /// (oldest first). Returns the number of events dropped.
  int add(QueuedEvent e, int maxSize) {
    _items.add(e);
    var dropped = 0;
    final limit = maxSize < 1 ? 1 : maxSize;
    while (_items.length > limit) {
      _items.removeAt(0);
      dropped++;
    }
    return dropped;
  }

  /// Removes every event matching [test]; returns how many were removed.
  int removeWhere(bool Function(QueuedEvent e) test) {
    final before = _items.length;
    _items.removeWhere(test);
    return before - _items.length;
  }

  /// Removes exactly these entries (by identity) if still queued.
  int removeEntries(Iterable<QueuedEvent> entries) {
    final set = Set<QueuedEvent>.identity()..addAll(entries);
    return removeWhere(set.contains);
  }

  bool containsEntry(QueuedEvent e) => _items.any((i) => identical(i, e));

  /// On-disk representation: `{v, entries: [{e, a, b?}]}`.
  Map<String, Object?> toJson() => <String, Object?>{
        'v': kQueueFormat,
        'entries': _items
            .map((q) => <String, Object?>{
                  'e': q.event,
                  'a': q.anonId,
                  if (q.batchId != null) 'b': q.batchId,
                })
            .toList(growable: false),
      };

  /// Puts restored [entries] ahead of anything already queued, then enforces
  /// [maxSize] (oldest dropped). Returns the number dropped by the cap.
  int restoreFront(List<QueuedEvent> entries, int maxSize) {
    _items.insertAll(0, entries);
    var dropped = 0;
    final limit = maxSize < 1 ? 1 : maxSize;
    while (_items.length > limit) {
      _items.removeAt(0);
      dropped++;
    }
    return dropped;
  }

  /// Builds the next batch from the head:
  ///  * if the head already belongs to a batch (a retry), return that batch
  ///    again with the same id;
  ///  * otherwise take contiguous un-batched events with the same anon id,
  ///    up to [maxBatchSize], and assign them a fresh id from [newId].
  PendingBatch? nextBatch(int maxBatchSize, String Function() newId) {
    if (_items.isEmpty) return null;
    final head = _items.first;
    final existing = head.batchId;
    if (existing != null) {
      final entries = _items
          .takeWhile((e) => e.batchId == existing)
          .toList(growable: false);
      return PendingBatch(existing, head.anonId, entries);
    }
    final max =
        maxBatchSize < 1 ? 1 : (maxBatchSize > 500 ? 500 : maxBatchSize);
    final entries = <QueuedEvent>[];
    for (final e in _items) {
      if (e.batchId != null ||
          e.anonId != head.anonId ||
          entries.length >= max) {
        break;
      }
      entries.add(e);
    }
    final id = newId();
    for (final e in entries) {
      e.batchId = id;
    }
    return PendingBatch(id, head.anonId, entries);
  }
}
