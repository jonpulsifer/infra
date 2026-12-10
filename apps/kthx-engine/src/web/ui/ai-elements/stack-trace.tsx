export function StackTrace({ trace }: { readonly trace: string }) {
  return (
    <details className="mt-1 rounded-md bg-secondary/50 px-2 text-destructive">
      <summary className="cursor-pointer py-1">Failure details</summary>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap pb-2">
        {trace}
      </pre>
    </details>
  );
}
