import { useEffect, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Close } from './Icons';
import './Modal.css';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  eyebrow?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** 提交中时禁止通过遮罩与 Esc 关闭 */
  locked?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
  size = 'md',
  className = '',
  locked = false,
}: ModalProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose, locked]);

  if (!open) return null;

  return createPortal(
    <div
      className={`modal-root modal-root--${size}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !locked) onClose();
      }}
    >
      <div
        className={`modal-card ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
      >
        <header className="modal-card__head">
          <div className="modal-card__heading">
            {eyebrow && <span className="eyebrow eyebrow--plain modal-card__eyebrow">{eyebrow}</span>}
            {title && (
              <h2 id={titleId} className="serif modal-card__title">
                {title}
              </h2>
            )}
          </div>
          <button
            type="button"
            className="modal-card__close"
            onClick={onClose}
            disabled={locked}
            aria-label="关闭弹窗"
          >
            <Close width={18} height={18} />
          </button>
        </header>
        <div className="modal-card__body">{children}</div>
        {footer && <footer className="modal-card__foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
