// Allow a scheduled refresh to pass a slow read. A read has more than one poll
// interval to finish, but must not occupy a slot for the general API's 65 s.
const FLEET_READ_TIMEOUT_MS = 18_000;
const MAX_PENDING_READS = 2;

export function createStudentFleetRefresh<T>(
  read: (signal: AbortSignal) => Promise<T>,
  onSuccess: (data: T) => void,
  onFailure: (error: Error) => void,
  timeoutMs = FLEET_READ_TIMEOUT_MS
) {
  const pending = new Map<number, { controller: AbortController; deadline: ReturnType<typeof setTimeout> }>();
  let issued = 0;
  let applied = 0;
  let queuedInvalidation = false;
  let stopped = false;

  function forget(id: number) {
    const attempt = pending.get(id);
    if (!attempt) return;
    pending.delete(id);
    clearTimeout(attempt.deadline);
    return attempt.controller;
  }

  function settle(id: number, publish: () => void) {
    if (!forget(id) || stopped) return;
    // Order success and failure alike. Only accepted responses may change the
    // fleet itself, its availability, or the server-time offset.
    if (id > applied) {
      applied = id;
      publish();
    }
    if (queuedInvalidation && pending.size === 0) refresh();
  }

  function refresh() {
    if (stopped) return;
    // This read starts after any queued transport event, so it covers it.
    queuedInvalidation = false;
    if (pending.size >= MAX_PENDING_READS) {
      const oldest = pending.keys().next();
      if (!oldest.done) forget(oldest.value)?.abort();
    }
    const id = ++issued;
    const controller = new AbortController();
    const deadline = setTimeout(() => {
      const error = new DOMException('The fleet refresh took too long.', 'TimeoutError');
      controller.abort(error);
      settle(id, () => onFailure(error));
    }, timeoutMs);
    pending.set(id, { controller, deadline });

    void read(controller.signal).then(
      (data) => settle(id, () => onSuccess(data)),
      (error: unknown) => settle(id, () => onFailure(error instanceof Error ? error : new Error('Could not refresh buses.')))
    );
  }

  function invalidate() {
    if (stopped) return;
    if (pending.size > 0) queuedInvalidation = true;
    else refresh();
  }

  function stop() {
    stopped = true;
    queuedInvalidation = false;
    for (const id of pending.keys()) forget(id)?.abort();
  }

  return { refresh, invalidate, stop };
}
