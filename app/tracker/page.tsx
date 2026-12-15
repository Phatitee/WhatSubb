import { Brand } from "../../components/brand";
import { TrackerRedirect } from "../../components/tracker-redirect";

export default function TrackerRedirectPage() {
  return (
    <>
      <meta httpEquiv="refresh" content="0;url=/app/" />
      <header className="nav">
        <div className="wrap navInner">
          <Brand href="/app/" />
        </div>
      </header>
      <TrackerRedirect />
    </>
  );
}
