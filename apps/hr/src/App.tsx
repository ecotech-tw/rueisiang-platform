import { Navigate, Outlet, Route, Routes, useLocation, useSearchParams } from "react-router";
import { useSession } from "./auth/session.js";
import { LiffAccountLinkPage } from "./auth/LiffAccountLinkPage.js";
import { useHrQuery } from "./routes/hr/api.js";
import { Login } from "./routes/Login.js";
import { Legal } from "./routes/Legal.js";
import { PageSpacing, PageStatus } from "./ui/index.js";
import { HrProfile } from "./routes/Profile.js";
import { HrClock, HrClockCalendar, HrClockLogs } from "./routes/hr/Clock.js";
import { HrClockCorrectionForm, HrForms, HrLeaveForm, HrOvertimeForm } from "./routes/hr/Forms.js";
import { HrLeaveSummary } from "./routes/hr/Leave.js";
import { HrNotifications } from "./routes/hr/Notifications.js";
import { HrExpenseEdit, HrExpenseForm, HrExpenses } from "./routes/hr/Expenses.js";
import { HrPayrollHistory, HrPayslipDetail } from "./routes/hr/Payroll.js";
import { HrScheduling } from "./routes/hr/Scheduling.js";
import { HrMySchedule } from "./routes/hr/MySchedule.js";
import { HrWork } from "./routes/hr/Work.js";
import { HrLayout } from "./routes/hr/HrLayout.js";

function RequireSession({ children }: { children: React.ReactNode }) {
  const { user, loading, error, reload } = useSession();
  const location = useLocation();
  const checkLineLink = Boolean(user?.lineLinkRequired && !user.lineLiffAuthenticated);
  const lineLink = useHrQuery<{ linked: boolean; pending: boolean; replaceRequired: boolean }>("/liff/link", checkLineLink);
  if (loading) return <PageStatus>載入中…</PageStatus>;
  if (error) return <PageStatus role="alert"><p>{error instanceof Error ? error.message : "讀取登入狀態失敗。"}</p><button type="button" onClick={() => void reload()}>重新嘗試</button></PageStatus>;
  if (!user) {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }
  if (checkLineLink && lineLink.isPending) return <PageStatus>確認 LINE 綁定狀態…</PageStatus>;
  if (checkLineLink && lineLink.error) return <PageStatus role="alert"><p>{lineLink.error instanceof Error ? lineLink.error.message : "讀取 LINE 綁定狀態失敗。"}</p><button type="button" onClick={() => void lineLink.refetch()}>重新嘗試</button></PageStatus>;
  if (checkLineLink) return <LiffAccountLinkPage replaceExisting={Boolean(lineLink.data?.replaceRequired)} intentExpired={!lineLink.data?.pending} />;
  if (user.hrSelfServiceKind === "worker" && !/^\/(?:clock(?:\/(?:calendar|logs))?|payroll(?:\/[^/]+\/[^/]+)?|my-schedule|expenses(?:\/new|\/[^/]+\/edit)?|notifications)$/.test(location.pathname)) {
    return <Navigate to="/clock" replace />;
  }
  return <>{children}</>;
}

function RedirectIfSignedIn({ children }: { children: React.ReactNode }) {
  const { user, loading } = useSession();
  const [params] = useSearchParams();
  if (loading) return <PageStatus>載入中…</PageStatus>;
  if (user) {
    const returnTo = params.get("returnTo");
    const safe = returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
    return <Navigate to={safe} replace />;
  }
  return <>{children}</>;
}

function HrShell() {
  // 有返回列的頁面在手機上把上內距讓給返回列：認 HrBackBar 自己帶的 data-back-bar，不必另外列網址或在頁面上標記。打卡頁與打卡子頁是滿版的，連內距都不要。
  return <PageSpacing spacing="compact-mobile"><div data-shell="" className="hr-app-shell block h-screen min-h-screen overflow-hidden max-[760px]:h-dvh max-[760px]:min-h-dvh max-[760px]:pr-[env(safe-area-inset-right)] max-[760px]:pl-[env(safe-area-inset-left)]"><main className="h-full min-h-0 w-full min-w-0 overflow-y-auto px-9 py-8 max-[900px]:px-4 max-[900px]:py-5 max-[760px]:px-3.5 max-[760px]:pt-4 max-[760px]:pb-7 max-[760px]:has-[[data-back-bar]]:pt-0 has-[[data-clock-page]]:overflow-hidden has-[[data-clock-page]]:p-0"><Outlet /></main></div></PageSpacing>;
}

export function App() {
  return <Routes>
    <Route path="/privacy" element={<Legal kind="privacy" />} />
    <Route path="/terms" element={<Legal kind="terms" />} />
    <Route path="/login" element={<RedirectIfSignedIn><Login /></RedirectIfSignedIn>} />
    <Route element={<RequireSession><HrShell /></RequireSession>}>
      <Route element={<HrLayout />}>
        <Route index element={<Navigate to="/clock" replace />} />
        <Route path="clock" element={<HrClock />} />
        <Route path="clock/calendar" element={<HrClockCalendar />} />
        <Route path="clock/logs" element={<HrClockLogs />} />
        <Route path="work" element={<HrWork />} />
        <Route path="forms" element={<HrForms />} />
        <Route path="payroll" element={<HrPayrollHistory />} />
        <Route path="payroll/:runId/:employmentId" element={<HrPayslipDetail />} />
        <Route path="notifications" element={<HrNotifications />} />
        <Route path="forms/new" element={<HrClockCorrectionForm />} />
        <Route path="forms/overtime" element={<HrOvertimeForm />} />
        <Route path="forms/leave" element={<HrLeaveForm />} />
        <Route path="expenses" element={<HrExpenses />} />
        <Route path="expenses/new" element={<HrExpenseForm />} />
        <Route path="expenses/:id/edit" element={<HrExpenseEdit />} />
        <Route path="scheduling" element={<HrScheduling />} />
        <Route path="my-schedule" element={<HrMySchedule />} />
        <Route path="profile" element={<HrProfile />} />
        <Route path="profile/leave" element={<HrLeaveSummary />} />
      </Route>
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}
