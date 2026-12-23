import { Wordmark } from "@/components/brand";
import { appConfig } from "@/lib/app-config";

/** Every address that leads nowhere. It may be somebody who is signed out: `/` sends the others on. */
export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <Wordmark name={appConfig().productName} />
        <h1 className="text-3xl font-semibold leading-tight tracking-tight">There is no page here</h1>
        <p className="text-muted-foreground">The address may be mistyped, or what was here has moved or been deleted.</p>
        <a href="/" className="inline-flex min-h-11 items-center rounded-full bg-primary px-6 font-semibold text-primary-foreground hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background dark:hover:brightness-110">
          Go to the start
        </a>
      </div>
    </main>
  );
}
