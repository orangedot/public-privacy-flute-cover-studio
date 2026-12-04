export interface UndoController<T> {
  canUndo: () => boolean;
  canRedo: () => boolean;
  record: (prevState: T) => void;
  undo: (currentState: T) => T | null;
  redo: (currentState: T) => T | null;
  clear: () => void;
}

export class LocalHistoryManager<T> implements UndoController<T> {
  private past: T[] = [];
  private future: T[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 80) {
    this.maxDepth = maxDepth;
  }

  public canUndo(): boolean {
    return this.past.length > 0;
  }

  public canRedo(): boolean {
    return this.future.length > 0;
  }

  public record(prevState: T): void {
    this.past.push(prevState);
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    this.future = [];
  }

  public undo(currentState: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) {
      return null;
    }
    this.future.push(currentState);
    return prev;
  }

  public redo(currentState: T): T | null {
    const next = this.future.pop();
    if (next === undefined) {
      return null;
    }
    this.past.push(currentState);
    return next;
  }

  public clear(): void {
    this.past = [];
    this.future = [];
  }
}
