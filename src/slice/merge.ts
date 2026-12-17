export interface TimedStreamItem {
  ts: bigint;
  stream: string;
  seq: number;
}

interface HeapEntry<T extends TimedStreamItem> {
  item: T;
  iterator: AsyncIterator<T>;
}

function compare<T extends TimedStreamItem>(left: T, right: T): number {
  if (left.ts < right.ts) return -1;
  if (left.ts > right.ts) return 1;
  if (left.stream < right.stream) return -1;
  if (left.stream > right.stream) return 1;
  return left.seq - right.seq;
}

function push<T extends TimedStreamItem>(
  heap: HeapEntry<T>[],
  entry: HeapEntry<T>,
): void {
  heap.push(entry);
  let child = heap.length - 1;
  while (child > 0) {
    const parent = Math.floor((child - 1) / 2);
    if (compare(heap[parent]!.item, entry.item) <= 0) break;
    heap[child] = heap[parent]!;
    child = parent;
  }
  heap[child] = entry;
}

function pop<T extends TimedStreamItem>(
  heap: HeapEntry<T>[],
): HeapEntry<T> | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!first || !last || heap.length === 0) return first;
  let parent = 0;
  while (true) {
    const left = parent * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    const child =
      right < heap.length && compare(heap[right]!.item, heap[left]!.item) < 0
        ? right
        : left;
    if (compare(last.item, heap[child]!.item) <= 0) break;
    heap[parent] = heap[child]!;
    parent = child;
  }
  heap[parent] = last;
  return first;
}

export async function* mergeSorted<T extends TimedStreamItem>(
  sources: Array<AsyncIterable<T>>,
): AsyncGenerator<T> {
  const heap: HeapEntry<T>[] = [];
  const iterators: AsyncIterator<T>[] = [];
  try {
    for (const source of sources) {
      const iterator = source[Symbol.asyncIterator]();
      iterators.push(iterator);
      const first = await iterator.next();
      if (!first.done) push(heap, { item: first.value, iterator });
    }

    while (heap.length > 0) {
      const entry = pop(heap);
      if (!entry) return;
      yield entry.item;
      const next = await entry.iterator.next();
      if (!next.done)
        push(heap, { item: next.value, iterator: entry.iterator });
    }
  } finally {
    await Promise.all(iterators.map((iterator) => iterator.return?.()));
  }
}
