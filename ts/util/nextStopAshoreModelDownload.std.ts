// Copyright 2026 Next Stop Ashore contributors
// SPDX-License-Identifier: AGPL-3.0-only

export type ContentRangeType = Readonly<{
  start: number;
  end: number;
  total?: number;
}>;

/**
 * Parse an HTTP Content-Range header for a byte-range response.
 * Invalid or internally inconsistent ranges are rejected before appending data.
 */
export function parseContentRangeHeader(
  header: string
): ContentRangeType | undefined {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) {
    return undefined;
  }

  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? undefined : Number(match[3]);

  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    end < start ||
    (total !== undefined &&
      (!Number.isSafeInteger(total) || total <= end || start >= total))
  ) {
    return undefined;
  }

  return total === undefined ? { start, end } : { start, end, total };
}
