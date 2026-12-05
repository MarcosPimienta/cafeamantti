// Shown at once when moving between admin pages, while the server loads the
// next one (without it the click seemed to do nothing until all data arrived).
export default function AdminLoading() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true">
      <div className="h-9 w-64 rounded-xl bg-foreground/[0.06]" />
      <div className="h-4 w-96 max-w-full rounded bg-foreground/[0.04]" />
      <div className="grid gap-4 grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-[110px] rounded-2xl bg-foreground/[0.04]" />)}
      </div>
      <div className="h-[420px] rounded-2xl bg-foreground/[0.04]" />
    </div>
  );
}
