// One git write of the mod at a time, in the Git tab and the Changes tab (ADR-0018). Pure: both gates share one object.
// Each field is null or { action, root, on }. A gate checks and takes a field in the same turn, with no await between.
export class WriteLock {
  constructor() {
    // A write in flight, or a Changes confirm from its re-check to its last step.
    this.running = null;
    // A read that can lead to a write (the Git re-check, the Discard press read).
    this.checking = null;
  }

  get busy() {
    return this.running ?? this.checking;
  }
}
