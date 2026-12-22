// Only remove recognizable upload labels and file suffixes. Keep version labels
// such as (Live), (Remix) and (Slowed) for the provider to distinguish.
const domain = /^(?:https?:\/\/)?(?:www\.)?(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:com|net|org|ru|io|fm|cc|xyz|info|me|online)\/?$/iu
const repostLabel = /^(?:re[ -]?upload(?:ed)?|repost(?:ed)?|перезалив|перезалито|репост)(?:\s+(?:by|from|от)\s+[^()[\],+]+)?$/iu
const label = /^(?:official (?:audio|video|music video)|lyrics?(?: video)?|hq|hd|free download)$/iu
const version = /^(?:remix|live|slowed|sped[ -]?up|speed[ -]?up|nightcore|cover|instrumental|acoustic|edit|demo|rework|bootleg|reverb|karaoke|ремикс|кавер|замедлено|ускорено|акустика|инструментал)(?:$|\s*[+(\/]|\s+(?:at|from|by|version|edit|mix|remix|версия)(?![\p{L}\p{N}]))/iu
const normalized = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/gu, ' ').trim()

export function cleanUploadTitle(rawTitle: string) {
  let title = rawTitle.trim().replace(/\.(?:mp3|wav|flac|m4a|ogg|aac)$/iu, '').trim()
  title = title.replace(/\s*[([]([^()[\]]+)[)\]]/gu, (whole, content: string) =>
    domain.test(content.trim()) || label.test(content.trim()) || repostLabel.test(content.trim()) ? ' ' : whole)
    .trim().replace(/^(?:re[ -]?upload(?:ed)?|repost(?:ed)?|перезалив|перезалито|репост)\s*[:：|–—-]\s*/iu, '')
  const suffix = title.split(/\s+[–—―|｜¦-]\s*/u).at(-1)
  if (suffix && suffix !== title && (domain.test(suffix) || repostLabel.test(suffix))) {
    title = title.slice(0, -suffix.length).replace(/\s+[–—―|｜¦-]\s*$/u, '')
  }
  return title.replace(/\s+/gu, ' ').trim() || rawTitle.trim()
}

export function uploadCredit(title: string, artist: string, allowUnconfirmed = false) {
  // A double dash is an explicit credit separator. With a single dash, require
  // an exact artist match or a distinctive uppercase credit. This preserves
  // ordinary hyphenated titles such as Spider-Man and version suffixes.
  const separated = title.match(/^(.{1,90}?)(\s*--+\s*|\s+[-‐‑‒−]\s+|\s*[–—―|｜¦]\s*|\s+[/:：•·]\s+|[:：]\s+)(.+)$/u)
    ?? title.match(/^(.{1,90}?)(-)\s*(.+)$/u)
  if (separated) {
    const [, prefixRaw, separator, restRaw] = separated
    const prefix = prefixRaw.trim(), rest = restRaw.trim()
    const exactArtist = !!artist && normalized(prefix) === normalized(artist)
    const uppercaseCredit = /^\p{Lu}[\p{Lu}\p{N} &.'’]{2,59}$/u.test(prefix) && /\p{Lu}/u.test(prefix)
      && !/^\p{Lu}[\p{Lu}\p{N} &.'’]*$/u.test(rest)
    const explicitSeparator = /^\s*--+\s*$/u.test(separator)
    // An unspaced hyphen can be part of a word (post-rock). Without an exact
    // artist match, accept an uppercase credit only across scripts.
    const mixedScripts = (/\p{Script=Latin}/u.test(prefix) && /^\p{Script=Cyrillic}/u.test(rest))
      || (/\p{Script=Cyrillic}/u.test(prefix) && /^\p{Script=Latin}/u.test(rest))
    const credit = (allowUnconfirmed || uppercaseCredit) && (separator !== '-' || mixedScripts && uppercaseCredit)
    if (prefix && rest && !version.test(rest) && !label.test(rest) && (exactArtist || credit || explicitSeparator)) {
      return { artist: prefix, title: rest }
    }
  }
}

/** Prepare one automatic query without changing the displayed track metadata. */
export function soundCloudLyricsQuery(rawTitle: string, rawArtist: string): { artist: string; title: string } {
  const title = cleanUploadTitle(rawTitle)
  const artist = domain.test(rawArtist.trim()) ? '' : rawArtist.trim()
  return uploadCredit(title, artist) ?? { artist, title }
}
