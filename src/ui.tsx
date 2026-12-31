import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ImageOff, LoaderCircle, Search, X } from 'lucide-react'
import { preview } from './bridge'
import type { Send } from './model'
export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon-button ' + className} aria-label={label} title={label} {...props}>
      {children}
    </button>
  )
}
export function Busy({ children }: { children: ReactNode }) {
  return (
    <span className="row busy" role="status">
      <LoaderCircle className="spin" size={16} />
      {children}
    </span>
  )
}
export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-symbol">{icon}</div>
      <strong>{title}</strong>
      {children}
    </div>
  )
}
export function Finder({
  label,
  value,
  change,
  shortcut,
  focus,
}: {
  label: string
  value: string
  change: (s: string) => void
  shortcut?: string
  focus?: boolean
}) {
  return (
    <label className="finder">
      <Search size={16} />
      <input
        aria-label={label}
        type="search"
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
        autoFocus={focus}
      />
      {value ? (
        <IconButton label="검색어 지우기" onClick={() => change('')}>
          <X size={14} />
        </IconButton>
      ) : (
        shortcut && <kbd>{shortcut}</kbd>
      )}
    </label>
  )
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  lock = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  lock?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId()
  useEffect(() => {
    const dlg = ref.current!
    const focus = document.activeElement
    dlg.showModal()
    const preferred = dlg.querySelector<HTMLElement>('[data-autofocus],input:not([type=checkbox]),textarea')
    preferred?.focus()
    return () => {
      dlg.close()
      if (focus instanceof HTMLElement) focus.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={'modal' + (wide ? ' wide' : '')}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        if (!lock) close()
      }}
      onClick={(e) => {
        if (e.target === ref.current && !lock) close()
      }}
    >
      <div className="dialog-shell">
        <header className="dialog-head row">
          <h2 id={id}>{title}</h2>
          <IconButton label="닫기" onClick={close} disabled={lock}>
            <X />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Thumb({
  send,
  profile,
  rel,
  project = null,
  source = 'asset',
  stamp,
  large = false,
  alt = '',
}: {
  send: Send
  profile: string
  rel: string
  project?: string | null
  source?: string
  stamp: number
  large?: boolean
  alt?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        watch.disconnect()
        preview(send, profile, project, source, rel, stamp, large)
          .then((u) => {
            if (live) setUrl(u)
          })
          .catch(() => {
            if (live) setUrl('')
          })
      },
      { rootMargin: '64px' }
    )
    watch.observe(ref.current!)
    return () => {
      live = false
      watch.disconnect()
    }
  }, [send, profile, rel, project, source, stamp, large])
  return (
    <span className="thumb" ref={ref}>
      {url ? (
        <img className="frame__img" src={url} alt={alt} decoding="async" />
      ) : url === '' ? (
        <ImageOff size={18} />
      ) : null}
    </span>
  )
}
