/** Where each text node of the highlighted code starts, to find the node of an offset. */
export function textIndex(root: HTMLElement) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push(node);
    starts.push(length);
    length += node.length;
  }
  const point = (offset: number): [Text, number] => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return [nodes[low]!, Math.min(offset - starts[low]!, nodes[low]!.length)];
  };
  return { first: root.firstChild, length, point };
}
