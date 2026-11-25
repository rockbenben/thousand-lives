import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react'

function outside(event: PointerEvent<HTMLDialogElement>) {
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
}

export function Modal({
  className,
  label,
  onClose,
  dismissible = true,
  children,
}: {
  className: string
  label: string
  onClose: () => void
  dismissible?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const pressedOutside = useRef(false)

  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={label}
      closedby={dismissible ? 'any' : 'none'}
      onCancel={(e) => {
        if (!dismissible) e.preventDefault()
      }}
      onClose={(e) => {
        // StrictMode 的清理会排入 close 事件，此时同一个 dialog 可能已经重新打开。
        if (!e.currentTarget.open) onClose()
      }}
      onPointerDown={(e) => {
        pressedOutside.current = dismissible && e.button === 0 && !('closedBy' in e.currentTarget) && outside(e)
      }}
      onPointerUp={(e) => {
        // 两端都在遮罩才关闭，避免选中文字时拖出窗口就把它关掉。
        if (pressedOutside.current && dismissible && outside(e)) e.currentTarget.close()
        pressedOutside.current = false
      }}
    >
      {children}
    </dialog>
  )
}
