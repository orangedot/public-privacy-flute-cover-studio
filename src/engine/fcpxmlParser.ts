export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

export interface FcpAsset {
  id: string;
  name: string;
  basename: string;
  src: string;
  duration: number;
  start: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface FcpParsedClip {
  id: string;
  assetId: string;
  assetBasename: string;
  name: string;
  lane: number;
  startTime: number;
  trimStart: number;
  trimEnd: number;
  sourceDuration: number;
}

export interface FcpParsedProject {
  projectName: string;
  assets: FcpAsset[];
  clips: FcpParsedClip[];
  lanes: number[];
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match = attrRegex.exec(raw);
  while (match !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
    match = attrRegex.exec(raw);
  }
  return attrs;
}

export function parseXmlTree(xmlText: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const tagRegex = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;

  let match = tagRegex.exec(xmlText);
  while (match !== null) {
    const isClose = match[1] === '/';
    const tag = match[2];
    const attrStr = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    if (isClose) {
      if (stack.length > 1) {
        stack.pop();
      }
    } else {
      const node: XmlNode = {
        tag,
        attrs: parseAttributes(attrStr),
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      if (!isSelfClosing) {
        stack.push(node);
      }
    }

    match = tagRegex.exec(xmlText);
  }

  return root;
}

function findFirst(node: XmlNode, tag: string): XmlNode | null {
  for (const child of node.children) {
    if (child.tag === tag) {
      return child;
    }
    const nested = findFirst(child, tag);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function findAll(node: XmlNode, tag: string): XmlNode[] {
  const results: XmlNode[] = [];
  for (const child of node.children) {
    if (child.tag === tag) {
      results.push(child);
    }
    results.push(...findAll(child, tag));
  }
  return results;
}

export function parseFcpTime(raw: string | undefined): number {
  if (!raw) {
    return 0;
  }
  const trimmed = raw.trim().replace(/s$/i, '');
  if (trimmed.includes('/')) {
    const [numStr, denStr] = trimmed.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      return num / den;
    }
    return 0;
  }
  const val = Number(trimmed);
  return Number.isFinite(val) ? val : 0;
}

export function extractBasename(srcOrName: string): string {
  const cleaned = srcOrName.split('?')[0].split('#')[0];
  const parts = cleaned.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? cleaned;
  try {
    return decodeURIComponent(last).trim();
  } catch {
    return last.trim();
  }
}

export function parseFcpxml(xmlText: string): FcpParsedProject {
  const doc = parseXmlTree(xmlText);
  const resourcesNode = findFirst(doc, 'resources');
  const assetMap = new Map<string, FcpAsset>();

  if (resourcesNode) {
    for (const assetNode of findAll(resourcesNode, 'asset')) {
      const id = assetNode.attrs.id ?? '';
      if (!id) {
        continue;
      }
      const mediaRep = findFirst(assetNode, 'media-rep');
      const src = assetNode.attrs.src ?? mediaRep?.attrs.src ?? '';
      const name = assetNode.attrs.name ?? extractBasename(src);
      const basename = extractBasename(src || name);
      assetMap.set(id, {
        id,
        name,
        basename,
        src,
        duration: Math.max(0.5, parseFcpTime(assetNode.attrs.duration)),
        start: parseFcpTime(assetNode.attrs.start),
        hasVideo: assetNode.attrs.hasVideo !== '0',
        hasAudio: assetNode.attrs.hasAudio !== '0',
      });
    }
  }

  const projectNode = findFirst(doc, 'project');
  const projectName = projectNode?.attrs.name ?? 'Final Cut Sequence';
  const sequenceNode = findFirst(doc, 'sequence');
  const spineNode = sequenceNode ? findFirst(sequenceNode, 'spine') : findFirst(doc, 'spine');

  const clips: FcpParsedClip[] = [];
  let cursor = 0;

  const collectConnected = (parentNode: XmlNode, parentTimelineStart: number, parentMediaStart: number) => {
    for (const child of parentNode.children) {
      const isClipTag =
        child.tag === 'asset-clip' ||
        child.tag === 'clip' ||
        child.tag === 'video' ||
        child.tag === 'ref-clip';
      if (!isClipTag) {
        continue;
      }
      const assetId = child.attrs.ref ?? '';
      const asset = assetMap.get(assetId);
      const lane = Number(child.attrs.lane ?? '0');
      const childOffset = parseFcpTime(child.attrs.offset);
      const startTime = Math.max(0, parentTimelineStart + (childOffset - parentMediaStart));
      const clipDuration = Math.max(0.5, parseFcpTime(child.attrs.duration));
      const trimStart = Math.max(0, parseFcpTime(child.attrs.start) - (asset?.start ?? 0));
      const sourceDuration = Math.max(trimStart + clipDuration, asset?.duration ?? clipDuration);

      if (asset) {
        clips.push({
          id: `fcp-${clips.length + 1}`,
          assetId: asset.id,
          assetBasename: asset.basename,
          name: child.attrs.name ?? asset.name,
          lane: Number.isFinite(lane) ? lane : 0,
          startTime: Number(startTime.toFixed(3)),
          trimStart: Number(trimStart.toFixed(3)),
          trimEnd: Number((trimStart + clipDuration).toFixed(3)),
          sourceDuration: Number(sourceDuration.toFixed(3)),
        });
      }

      collectConnected(child, startTime, parseFcpTime(child.attrs.start));
    }
  };

  if (spineNode) {
    for (const item of spineNode.children) {
      const itemDuration = parseFcpTime(item.attrs.duration);
      const explicitOffset =
        item.attrs.offset !== undefined ? parseFcpTime(item.attrs.offset) : cursor;

      if (item.tag === 'gap') {
        collectConnected(item, explicitOffset, parseFcpTime(item.attrs.start));
        cursor = explicitOffset + itemDuration;
        continue;
      }

      const isClipTag =
        item.tag === 'asset-clip' ||
        item.tag === 'clip' ||
        item.tag === 'video' ||
        item.tag === 'ref-clip';

      if (isClipTag) {
        const assetId = item.attrs.ref ?? '';
        const asset = assetMap.get(assetId);
        const trimStart = Math.max(0, parseFcpTime(item.attrs.start) - (asset?.start ?? 0));
        const safeDur = Math.max(0.5, itemDuration);
        const sourceDuration = Math.max(trimStart + safeDur, asset?.duration ?? safeDur);

        if (asset) {
          clips.push({
            id: `fcp-${clips.length + 1}`,
            assetId: asset.id,
            assetBasename: asset.basename,
            name: item.attrs.name ?? asset.name,
            lane: 0,
            startTime: Number(explicitOffset.toFixed(3)),
            trimStart: Number(trimStart.toFixed(3)),
            trimEnd: Number((trimStart + safeDur).toFixed(3)),
            sourceDuration: Number(sourceDuration.toFixed(3)),
          });
        }

        collectConnected(item, explicitOffset, parseFcpTime(item.attrs.start));
        cursor = explicitOffset + itemDuration;
      }
    }
  }

  const lanes = Array.from(new Set(clips.map((c) => c.lane))).sort((a, b) => b - a);
  return {
    projectName,
    assets: Array.from(assetMap.values()),
    clips,
    lanes,
  };
}
