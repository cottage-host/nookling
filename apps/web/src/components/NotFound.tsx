import { Link } from "react-router";

export function NotFound() {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center text-center">
      <p className="text-5xl font-bold tracking-tight text-line-2">404</p>
      <p className="mt-3 font-semibold">This page doesn't exist</p>
      <Link to=".." className="mt-2 text-sm text-brand underline underline-offset-2">Go back</Link>
    </div>
  );
}
