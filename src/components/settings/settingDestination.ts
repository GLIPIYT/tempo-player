import type { SettingHit } from './settingsSearch'

// Labels belong to a particular disclosure. "Color" and "Height", for
// example, may occur in multiple cards on the same settings page.
export function settingDestination(section: HTMLElement, hit: SettingHit) {
  const cards = Array.from(section.querySelectorAll<HTMLElement>('[data-settings-card]'))
  const card = cards.find(node => node.dataset.settingsCard === hit.cards.at(-1))
  const parent = cards.find(node => node.dataset.settingsCard === hit.cards[0])
  const scope = card ?? parent ?? section
  const explicit = Array.from(scope.querySelectorAll<HTMLElement>('[data-setting]'))
    .find(node => node.dataset.setting === hit.field)
  if (explicit) return explicit

  const labels = scope.querySelectorAll<HTMLElement>(
    '.set-row-label, .btn, .seg-btn, .settings-line, .adv-toggle, .background-search-control-label, .processing-feature-heading h4, [aria-label]',
  )
  for (const node of labels) {
    const text = node.textContent?.trim()
    const label = node.getAttribute('aria-label')
    if (text !== hit.label && label !== hit.label && !text?.startsWith(hit.label + ':')
      && !label?.startsWith(hit.label + ' ')) continue
    return node.closest<HTMLElement>('.set-row, .processing-feature-heading') ?? node
  }
  // Some controls require an explicit choice (such as a custom theme).
  // Point to the prerequisite, never change the user's preferences.
  if (!card && parent) {
    return parent.querySelector<HTMLElement>('[data-setting-prerequisite], [role="status"]') ?? parent
  }
  const palette = scope.querySelector<HTMLElement>('[data-palette-mode]')
  if (palette && ['First color', 'Second color', 'Accent', 'Background', 'Surface', 'Play button', 'Advanced'].includes(hit.field)) return palette
  return scope.querySelector<HTMLElement>('.set-disclosure-summary, .set-subcategory-heading') ?? scope
}
