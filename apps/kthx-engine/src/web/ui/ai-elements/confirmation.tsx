import type { ComponentProps } from 'react';
import { Alert, AlertDescription, AlertTitle } from '../alert.tsx';
import { Button } from '../button.tsx';

export function Confirmation(props: ComponentProps<typeof Alert>) {
  return <Alert data-slot="confirmation" {...props} />;
}
export const ConfirmationTitle = AlertTitle;
export const ConfirmationDescription = AlertDescription;
export function ConfirmationActions(props: ComponentProps<'div'>) {
  return <div className="col-start-2 mt-2 flex gap-2" {...props} />;
}
export function ConfirmationAction(props: ComponentProps<typeof Button>) {
  return <Button type="button" size="sm" variant="outline" {...props} />;
}
