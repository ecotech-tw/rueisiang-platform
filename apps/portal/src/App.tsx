import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation, useSearchParams } from "react-router";
import { useSession } from "./auth/session.js";
import { PageStatus } from "./ui/index.js";
import { Roles } from "./routes/admin/Roles.js";
import { AdminUsers } from "./routes/admin/Users.js";
import { Sandbox } from "./routes/assistant/Sandbox.js";
import { AssistantSettings } from "./routes/assistant/Settings.js";
import { LineSettings } from "./routes/assistant/LineSettings.js";
import { Activity } from "./routes/crm/Activity.js";
import { Customers } from "./routes/crm/Customers.js";
import { Tags } from "./routes/crm/Tags.js";
import { Sync } from "./routes/crm/Sync.js";
import { Invite } from "./routes/Invite.js";
import { Login } from "./routes/Login.js";
import { Legal } from "./routes/Legal.js";
import { Profile } from "./routes/me/Profile.js";
import { HrEmployeeDetail, HrEmployees } from "./routes/hr/Employees.js";
import { HrLanding, HrLayout } from "./routes/hr/HrLayout.js";
import { AccountingLanding, AccountingLayout } from "./routes/accounting/AccountingLayout.js";
import { AccountingCategories } from "./routes/accounting/Categories.js";
import { AccountingExpenses } from "./routes/accounting/Expenses.js";
import { AccountingLedger } from "./routes/accounting/Ledger.js";
import { AccountingPettyCash } from "./routes/accounting/PettyCash.js";
import { HrAttendanceSettings } from "./routes/hr/AttendanceSettings.js";
import { HrAttendanceScopeManagement } from "./routes/hr/Locations.js";
import { HrInsuranceManagement } from "./routes/hr/InsuranceManagement.js";
import { HrSpecialWorkdays } from "./routes/hr/SpecialWorkdays.js";
import { HrAttendanceRecords } from "./routes/hr/AttendanceRecords.js";
import { HrScheduling } from "./routes/hr/Scheduling.js";
import { HrCalendar } from "./routes/hr/Calendar.js";
import { HrShifts } from "./routes/hr/Shifts.js";
import { HrSupportWorkers } from "./routes/hr/SupportWorkers.js";
import { HrCompensationManagement } from "./routes/hr/Compensation.js";
import { HrBonusManagement } from "./routes/hr/BonusManagement.js";
import { HrPayrollSettlement } from "./routes/hr/PayrollSettlement.js";
import { HrPayrollAdjustments } from "./routes/hr/PayrollAdjustments.js";
import { HrPayrollRecordDetail } from "./routes/hr/PayrollRecordDetail.js";
import { HrMonthlyData } from "./routes/hr/MonthlyData.js";
import { HrRequestCenter } from "./routes/hr/Requests.js";
import { HrLeaveTypes } from "./routes/hr/LeaveTypes.js";
import { HrLeaveGrants } from "./routes/hr/LeaveGrants.js";
import { HrAnnualLeave } from "./routes/hr/AnnualLeave.js";
import { HrAnnualLeaveSettings } from "./routes/hr/AnnualLeaveSettings.js";
import { ItemCategories } from "./routes/items/Categories.js";
import { Items } from "./routes/items/Items.js";
import { MediaImages } from "./routes/media/Images.js";
import { Payout } from "./routes/tools/Payout.js";
import { Categories } from "./routes/wms/Categories.js";
import { WarehouseMap } from "./routes/wms/Map.js";
import { Activity as WmsActivity } from "./routes/wms/Activity.js";
import { Inventory } from "./routes/wms/Inventory.js";
import { SkuMappings } from "./routes/tools/SkuMappings.js";
import { Scopes } from "./routes/tools/Scopes.js";
import { CyberbizSales } from "./routes/tools/CyberbizSales.js";
import { ShopReport } from "./routes/tools/ShopReport.js";
import { ReportsLanding, ReportsLayout } from "./routes/tools/reports/ReportsLayout.js";
import { RunLog } from "./routes/tools/reports/RunLog.js";
import { UploadReports } from "./routes/tools/reports/UploadReports.js";
import { ManualReports } from "./routes/tools/ManualReports.js";
import { Placeholder } from "./routes/Placeholder.js";
import { StyleGuide } from "./routes/StyleGuide.js";
import { AppShell } from "./shell/AppShell.js";

const Analytics = lazy(() => import("./routes/tools/analytics/Analytics.js").then((module) => ({ default: module.Analytics })));

/** 未登入就導去登入頁。這只是體驗上的導引，資料的把關在 API。 */
function RequireSession({ children }: { children: React.ReactNode }) {
  const { user, loading } = useSession();
  const location = useLocation();

  if (loading) return <PageStatus>載入中…</PageStatus>;
  if (!user) {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }
  return <>{children}</>;
}

/**
 * 已經登入的人不該再看到登入頁。
 *
 * 少了這個，按上一頁、或把 /login 存成書籤的人會看到一張登入表單，
 * 填一次才發現自己本來就登入著——最容易讓人以為「是不是被登出了」。
 *
 * returnTo 只接受站內路徑：讓 ?returnTo=https://evil.example 生效等於做出一個
 * 掛在公司網域上的開放轉址。
 */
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

export function App() {
  return (
    <Routes>
      <Route path="/privacy" element={<Legal kind="privacy" />} />
      <Route path="/terms" element={<Legal kind="terms" />} />
      <Route
        path="/login"
        element={
          <RedirectIfSignedIn>
            <Login />
          </RedirectIfSignedIn>
        }
      />
      {/*
        * 設密碼頁在登入之前，跟 /login 一樣不套 AppShell。
        * 但這一頁不做「已登入就轉走」：拿到邀請連結的人可能正用別人的瀏覽器，
        * 或自己已經登入了另一個帳號——把他轉去首頁只會讓那條連結看起來壞掉。
        */}
      <Route path="/invite/:token" element={<Invite />} />

      <Route
        element={
          <RequireSession>
            <AppShell />
          </RequireSession>
        }
      >
        <Route index element={<Navigate to="/crm/customers" replace />} />

        <Route path="crm">
          <Route path="customers" element={<Customers />} />
          <Route path="tags" element={<Tags />} />
          <Route path="activity" element={<Activity />} />
          <Route path="sync" element={<Sync />} />
        </Route>

        <Route path="items">
          <Route path="catalog" element={<Items />} />
          <Route path="categories" element={<ItemCategories />} />
          <Route path="sku-mappings" element={<SkuMappings />} />
        </Route>

        <Route path="wms">
          <Route path="map" element={<WarehouseMap />} />
          <Route path="inventory" element={<Inventory />} />
          <Route path="sku-mappings" element={<Navigate to="/items/sku-mappings" replace />} />
          <Route path="categories" element={<Categories />} />
          <Route path="activity" element={<WmsActivity />} />
        </Route>

        <Route path="media">
          <Route index element={<Navigate to="/media/images" replace />} />
          <Route path="images" element={<MediaImages />} />
        </Route>

        <Route path="tools">
          {/* 報表執行：自動來源與上傳來源共用分頁與一份執行紀錄。 */}
          <Route path="reports" element={<ReportsLayout />}>
            <Route index element={<ReportsLanding />} />
            <Route path="run/cyberbiz-payout" element={<Payout />} />
            <Route path="run/cyberbiz-sales" element={<CyberbizSales />} />
            <Route path="run/cyberbiz-shop" element={<ShopReport />} />
            <Route path="run/upload" element={<UploadReports />} />
            <Route path="run/shopee" element={<Navigate to="/tools/reports/run/upload" replace />} />
            <Route path="log" element={<RunLog />} />
          </Route>
          {/* 舊網址：可能有人加在書籤裡，留著導過去。 */}
          <Route path="payout" element={<Navigate to="/tools/reports/run/cyberbiz-payout" replace />} />
          <Route path="analytics" element={<Suspense fallback={<PageStatus>載入統計頁…</PageStatus>}><Analytics /></Suspense>} />
          <Route path="scopes" element={<Scopes />} />
          <Route path="payout/settings" element={<Navigate to="/tools/scopes" replace />} />
          <Route path="manual-reports" element={<ManualReports />} />
          <Route path="cyberbiz-sales" element={<Navigate to="/tools/reports/run/cyberbiz-sales" replace />} />
          <Route path="shop-report" element={<Navigate to="/tools/reports/run/cyberbiz-shop" replace />} />
          <Route path="shopee-sales" element={<Navigate to="/tools/reports/run/shopee" replace />} />
          <Route path="shopee-sales/settings" element={<Navigate to="/tools/scopes" replace />} />
          <Route path="sku-mappings" element={<Navigate to="/items/sku-mappings" replace />} />
          <Route path="product-categories" element={<Navigate to="/items/categories" replace />} />
          <Route path="external-products" element={<Navigate to="/items/sku-mappings" replace />} />
        </Route>

        <Route path="assistant">
          <Route path="sandbox" element={<Sandbox />} />
          <Route path="settings" element={<AssistantSettings />} />
          <Route path="line" element={<LineSettings />} />
        </Route>

        <Route path="accounting" element={<AccountingLayout />}>
          <Route index element={<AccountingLanding />} />
          <Route path="ledger" element={<AccountingLedger />} />
          <Route path="expenses" element={<AccountingExpenses />} />
          <Route path="petty-cash" element={<AccountingPettyCash />} />
          <Route path="categories" element={<AccountingCategories />} />
        </Route>

        <Route path="hr" element={<HrLayout />}>
          <Route index element={<HrLanding />} />
          <Route path="employees" element={<HrEmployees />} />
          <Route path="employees/:id" element={<HrEmployeeDetail />} />
          <Route path="support-workers" element={<HrSupportWorkers />} />
          <Route path="requests" element={<HrRequestCenter />} />
          <Route path="leave-types" element={<HrLeaveTypes />} />
          <Route path="leave-grants" element={<HrLeaveGrants />} />
          <Route path="annual-leave" element={<HrAnnualLeave />} />
          <Route path="annual-leave/settings" element={<HrAnnualLeaveSettings />} />
          <Route path="insurance" element={<HrInsuranceManagement />} />
          <Route path="attendance-settings" element={<HrAttendanceSettings />} />
          <Route path="attendance-scope" element={<HrAttendanceScopeManagement />} />
          <Route path="special-workdays" element={<HrSpecialWorkdays />} />
          <Route path="attendance-records" element={<HrAttendanceRecords />} />
          {/* 舊網址相容：申請與審核已從出勤管理移到獨立工作區。 */}
          <Route path="overtime" element={<Navigate to="/hr/requests?type=overtime" replace />} />
          <Route path="scheduling" element={<HrScheduling />} />
          <Route path="scheduling/shifts" element={<HrShifts />} />
          <Route path="scheduling/calendar" element={<HrCalendar />} />
          {/* 舊網址相容：員工可打卡辦公位置改由出勤範圍管理維護。 */}
          <Route path="scheduling/locations" element={<Navigate to="/hr/attendance-scope" replace />} />
          <Route path="compensation" element={<HrCompensationManagement />} />
          <Route path="payroll-settings" element={<HrCompensationManagement settingsOnly />} />
          <Route path="payroll" element={<Navigate to="/hr/payroll-settlement" replace />} />
          <Route path="bonus" element={<HrBonusManagement />} />
          <Route path="payroll-settlement" element={<HrPayrollSettlement />} />
          <Route path="payroll-adjustments" element={<HrPayrollAdjustments />} />
          <Route path="payroll-settlement/:runId/:personKind/:personId" element={<HrPayrollRecordDetail />} />
          <Route path="monthly-data" element={<HrMonthlyData />} />
        </Route>

        <Route path="admin">
          <Route path="users" element={<AdminUsers />} />
          <Route path="roles" element={<Roles />} />
        </Route>

        <Route path="me" element={<Profile />} />
        <Route path="style-guide" element={<StyleGuide />} />

        <Route path="*" element={<Placeholder title="找不到頁面" phase="—" from="—" />} />
      </Route>
    </Routes>
  );
}
