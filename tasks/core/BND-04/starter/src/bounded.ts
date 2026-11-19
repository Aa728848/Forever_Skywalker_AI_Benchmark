export interface Limits { readonly maxBytes: number; readonly maxDepth: number; readonly maxNodes: number }
export class ParseLimitError extends Error { readonly reason: 'bytes' | 'depth' | 'nodes'; readonly offset: number; constructor(reason: 'bytes' | 'depth' | 'nodes', offset: number) { super(reason + ' limit at ' + offset); this.reason=reason; this.offset=offset; } }
export function parseBounded(text: string, limits: Limits): unknown {
  void limits;
  return JSON.parse(text);
}
