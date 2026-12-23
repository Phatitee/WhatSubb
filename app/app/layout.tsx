import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "../pulse-schedule.css";
import "../feed.css";
import { AppShell } from "../../components/app-shell";

const EARLY_ME_BOOTSTRAP = `(function(){if(typeof window==="undefined"||window.__wsMeInit)return;window.__wsMeReady=null;window.__wsMeInit=fetch("/api/v1/me",{credentials:"same-origin",cache:"no-store"}).then(function(r){return r.text().then(function(t){var j=null;try{j=t?JSON.parse(t):null;}catch(e){}var res={ok:r.ok,status:r.status,data:j};window.__wsMeReady=res;return res;});},function(e){var res={error:e};window.__wsMeReady=res;return res;});})();`;

/** Holds the browser's install prompt until the app's own script is ready to offer it. */
const EARLY_INSTALL_CAPTURE = `(function(){if(typeof window==="undefined"||window.__wsInstallCapture)return;window.__wsInstallCapture=true;window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__wsInstallPrompt=e;});window.addEventListener("appinstalled",function(){window.__wsInstallPrompt=null;});})();`;

export default function AppSectionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="pulse-app" lang="en">
      <script dangerouslySetInnerHTML={{ __html: EARLY_ME_BOOTSTRAP }} />
      <script dangerouslySetInnerHTML={{ __html: EARLY_INSTALL_CAPTURE }} />
      <AppShell>{children}</AppShell>
    </div>
  );
}
