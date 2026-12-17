import type { AmmoDesign } from './types';

/**
 * Lightweight snapshot-based Undo/Redo stack per active round.
 * Stores deep clones of AmmoDesign (pure JSON, tiny memory footprint).
 */
export class DesignHistory {
  private undoStack: AmmoDesign[] = [];
  private redoStack: AmmoDesign[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 30) {
    this.maxEntries = maxEntries;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  pushSnapshot(design: AmmoDesign): void {
    this.undoStack.push(structuredClone(design));
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(current: AmmoDesign): AmmoDesign | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(structuredClone(current));
    return prev;
  }

  redo(current: AmmoDesign): AmmoDesign | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(structuredClone(current));
    return next;
  }
}
