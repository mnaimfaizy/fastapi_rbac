import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Names the action and its target, such as "Delete user ‘Marcus Webb’?". */
  title: string;
  /** What the action affects, and whether it can be undone. */
  description: ReactNode;
  /** Verb for the confirm button, such as "Delete user". */
  confirmLabel: string;
  cancelLabel?: string;
  /**
   * Runs on confirm. While a returned promise is pending the dialog stays
   * open and both buttons are disabled; it closes when the promise resolves
   * and stays open if it rejects, so the caller can show the error.
   */
  onConfirm: () => unknown;
  /** Danger styling for the confirm button. On by default. */
  destructive?: boolean;
  /**
   * When set, the person must type this exact text, such as a role's name,
   * before the confirm button turns on.
   */
  confirmText?: string;
  /**
   * An optional icon beside the title, such as the phone the Sign out
   * everywhere artboard draws. It sits in a tinted circle, red when
   * `destructive`. Without it the header is title and description alone.
   */
  icon?: ReactNode;
}

/*
 * Web v1 values that differ from the ShadCN primitives. The theme has no
 * shadow token, so the artboard's shadow is written out.
 */
const CONTENT_CLASS =
  'gap-5 rounded-xl shadow-[0_10px_30px_rgba(17,24,39,0.10),0_2px_6px_rgba(17,24,39,0.06)] sm:max-w-[480px]';
const TITLE_CLASS = 'leading-[1.35]';
const DESCRIPTION_CLASS = 'text-foreground-secondary leading-[1.55]';
const BUTTON_CLASS = 'px-3.5 leading-none shadow-none';

/** One confirmation for every destructive or far-reaching action. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  destructive = true,
  confirmText,
  icon,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const fieldId = useId();

  useEffect(() => {
    if (open) {
      setTyped('');
    }
  }, [open]);

  const matches = confirmText === undefined || typed === confirmText;

  async function handleConfirm() {
    if (!matches || pending) {
      return;
    }
    setPending(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // The caller reports the failure; keep the dialog open for a retry.
    } finally {
      setPending(false);
    }
  }

  function handleOpenChange(next: boolean) {
    if (!pending) {
      onOpenChange(next);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent className={CONTENT_CLASS}>
        {icon ? (
          <div className="flex gap-4">
            <span
              aria-hidden="true"
              className={cn(
                'flex size-10 shrink-0 items-center justify-center rounded-full [&_svg]:size-5 [&_svg]:stroke-[1.75]',
                destructive
                  ? 'bg-status-danger text-status-danger-foreground'
                  : 'bg-muted text-foreground'
              )}
            >
              {icon}
            </span>
            <AlertDialogHeader className="min-w-0 text-left">
              <AlertDialogTitle className={TITLE_CLASS}>
                {title}
              </AlertDialogTitle>
              <AlertDialogDescription className={DESCRIPTION_CLASS}>
                {description}
              </AlertDialogDescription>
            </AlertDialogHeader>
          </div>
        ) : (
          <AlertDialogHeader>
            <AlertDialogTitle className={TITLE_CLASS}>{title}</AlertDialogTitle>
            <AlertDialogDescription className={DESCRIPTION_CLASS}>
              {description}
            </AlertDialogDescription>
          </AlertDialogHeader>
        )}
        {confirmText !== undefined ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void handleConfirm();
            }}
          >
            <Label htmlFor={fieldId} className="font-normal">
              Type <code className="font-mono font-medium">{confirmText}</code>{' '}
              to confirm
            </Label>
            <Input
              id={fieldId}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
            />
          </form>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel className={BUTTON_CLASS} disabled={pending}>
            {cancelLabel}
          </AlertDialogCancel>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            className={cn(
              BUTTON_CLASS,
              destructive && 'border-destructive border'
            )}
            disabled={!matches || pending}
            aria-busy={pending || undefined}
            onClick={() => void handleConfirm()}
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
