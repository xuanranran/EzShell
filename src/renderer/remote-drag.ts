import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { topLevelRemotePaths } from '../shared/remote-paths'

const parent = (path: string) => path.replace(/\/[^/]+\/?$/, '') || '/'
type Gesture = { pointer: number; x: number; y: number; element: HTMLElement; paths: string[]; select(): void; active: boolean; preview?: HTMLElement; target?: string }

/** Keep remote moves in the renderer; hand over to the OS only on leaving the window. */
export function useRemoteDrag(options: {
  disabled: boolean; hover(path?: string): void; move(paths: string[], folder: string): void; export(paths: string[]): void
}) {
  const latest = useRef(options); latest.current = options
  const gesture = useRef<Gesture | undefined>(undefined)
  const suppressClick = useRef(0)
  useEffect(() => {
    const targetAt = (current: Gesture, event: PointerEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-remote-drop-path]')
      const target = element && current.element.closest('.files-pane')?.contains(element) ? element.dataset.remoteDropPath : undefined
      return target && current.paths.some(path => parent(path) !== target) &&
        !current.paths.some(path => target === path || target.startsWith(path + '/')) ? target : undefined
    }
    const clear = () => {
      const current = gesture.current
      gesture.current = undefined
      current?.preview?.remove()
      if (current?.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer)
      latest.current.hover()
      return current
    }
    const move = (event: PointerEvent) => {
      const current = gesture.current
      if (!current || current.pointer !== event.pointerId) return
      if (!(event.buttons & 1) || latest.current.disabled) { clear(); return }
      if (!current.active && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return
      event.preventDefault()
      if (!current.active) {
        current.active = true; current.select()
        current.element.setPointerCapture(current.pointer)
        const preview = document.createElement('div')
        preview.className = 'file-drag-preview remote-drag-preview'
        preview.textContent = current.paths.length > 1 ? `${current.paths.length} 个项目` : current.paths[0].split('/').at(-1)!
        document.body.append(preview); current.preview = preview
      }
      suppressClick.current = Date.now() + 400
      // No metadata traversal or file contents are requested for internal moves.
      if (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= innerWidth - 1 || event.clientY >= innerHeight - 1) {
        const paths = current.paths; clear(); latest.current.export(paths); return
      }
      if (current.preview) {
        current.preview.style.left = Math.min(innerWidth - current.preview.offsetWidth - 4, event.clientX + 12) + 'px'
        current.preview.style.top = Math.min(innerHeight - current.preview.offsetHeight - 4, event.clientY + 12) + 'px'
      }
      current.target = targetAt(current, event)
      latest.current.hover(current.target)
    }
    const up = (event: PointerEvent) => {
      if (gesture.current?.pointer !== event.pointerId) return
      const current = clear()
      if (!current?.active) return
      event.preventDefault(); suppressClick.current = Date.now() + 400
      // A wheel scroll or a directory refresh may have changed the row under
      // the pointer since the last move event. Use the actual release target.
      const target = targetAt(current, event)
      if (target && !latest.current.disabled) latest.current.move(current.paths, target)
    }
    const cancel = () => { clear() }
    window.addEventListener('pointermove', move, { passive: false }); window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel); window.addEventListener('blur', cancel)
    window.addEventListener('keydown', cancelOnEscape)
    function cancelOnEscape(event: KeyboardEvent) { if (event.key === 'Escape') clear() }
    return () => {
      clear(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', cancelOnEscape)
    }
  }, [])
  return {
    begin(event: ReactPointerEvent<HTMLElement>, paths: string[], select: () => void) {
      if (event.button !== 0 || event.pointerType !== 'mouse' || latest.current.disabled || (event.target as HTMLElement).closest('input, .tree-expand')) return
      paths = topLevelRemotePaths(paths).filter(path => path !== '/')
      if (paths.length) gesture.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, element: event.currentTarget, paths, select, active: false }
    },
    click(event: ReactMouseEvent) {
      if (Date.now() < suppressClick.current) { event.preventDefault(); event.stopPropagation() }
    },
  }
}
