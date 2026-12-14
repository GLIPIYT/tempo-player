import { Fragment, type ReactNode } from 'react'
import { useSettings } from '../../state/settings'
import { useT } from '../../i18n'
import { visible, type Target } from './model'

export function OrderedActions({ target, items }: { target: Target; items: Record<string, ReactNode> }) {
  const { settings } = useSettings()
  const t = useT()
  const rows = visible(settings.arrangement, target).filter((id) => items[id])
  if (!rows.length) return <span className="menu-item is-static">{t('Actions hidden in Arrangement')}</span>
  return (
    <>
      {rows.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ['player', 'delete', 'hide'].includes(id) && <div className="menu-sep" />}
          {items[id]}
        </Fragment>
      ))}
    </>
  )
}
