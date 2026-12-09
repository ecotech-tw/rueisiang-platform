export const LEGAL_DOCUMENTS = {
  privacy: { title: "隱私權政策", path: "/privacy" },
  terms: { title: "服務條款", path: "/terms" },
} as const;

export type LegalDocumentKind = keyof typeof LEGAL_DOCUMENTS;

const DOCUMENT_CONTENT = {
  privacy: {
    introduction: "本政策說明瑞香內部系統整合平台及員工 HR 站（以下合稱「本平台」）如何蒐集、處理及利用個人資料。本平台供經授權的同仁與合作人員使用，不是對外開放註冊的消費購物網站。",
    sections: [
      {
        title: "一、蒐集的資料與用途",
        paragraphs: [
          "為提供帳號驗證、權限管理及內部營運服務，本平台依您使用的功能，處理帳號識別碼、姓名、Email、頭像、角色與授權資料，以及登入、操作與系統錯誤等必要紀錄。使用帳號密碼登入時，密碼以雜湊方式儲存。",
          "依職務與功能，資料可能包括客戶聯絡及交易資料、庫存與營運報表、人事與聯絡資料、排班、出勤、請假、薪資、保險、報帳及上傳的附件。這些資料用於相應的客戶服務、營運管理、人事行政、薪資作業、帳務處理及稽核。",
          "使用 GPS 打卡時，本平台會在您開啟需定位的打卡頁面或操作打卡，並允許瀏覽器取得位置後，處理該次定位座標與精確度，以確認打卡範圍及保存出勤紀錄；不以此功能持續追蹤背景位置。未提供必要資料時，相關登入或業務功能可能無法使用。",
        ],
      },
      {
        title: "二、Google、LINE 與外部服務",
        paragraphs: [
          "使用 Google 登入時，本平台透過 OAuth 取得帳號識別資訊、Email、姓名及頭像，用於驗證身分及顯示帳號資訊，不會取得您的 Google 密碼。一般 Google 登入僅要求 openid、email 及 profile 權限，不會因此讀取您的 Gmail 或 Google Drive。",
          "使用 LINE 登入、帳號綁定或小香助理時，本平台會處理 LINE 使用者識別碼、綁定資訊，以及您傳送的訊息與附件，用於身分驗證、訊息回覆及您操作的服務。",
          "報表整合另由管理者授權指定的 Google 帳號使用 Gmail、Google Drive 與試算表功能，以讀取報表作業所需的驗證信或附件、整理及保存報表；此授權與一般使用者的 Google 登入分開。",
          "使用 AI 助理時，對話、附件及回答問題所需的業務資料，可能傳送至該功能所使用的 AI 服務供應商處理。請勿輸入與工作無關的個人資料，或您未獲授權提供的機密資訊。",
        ],
      },
      {
        title: "三、Cookie 與裝置資訊",
        paragraphs: [
          "本平台使用維持登入、OAuth 驗證及記住授權裝置所需的 Cookie。瀏覽器也可能保存必要的介面設定。您可以透過瀏覽器管理或清除這些資料，但停用必要 Cookie 可能使登入或裝置驗證無法正常運作。",
          "提供服務的基礎設施亦可能處理 IP 位址、瀏覽器資訊及請求紀錄，用於傳輸服務、安全防護與故障排查。",
        ],
      },
      {
        title: "四、利用範圍與資料保護",
        paragraphs: [
          "個人資料限於業務所需的授權人員，以及提供主機、儲存、身分驗證、通訊、報表或 AI 處理的服務供應商，在提供服務所需範圍內處理；依法令要求或配合合法調查時，亦可能提供必要資料。本平台不以販售個人資料為目的。",
          "本平台依帳號角色及授權控制資料存取，並使用加密傳輸等措施降低未授權存取的風險。外部服務可能在臺灣以外地區處理資料；相關處理也受該服務的隱私政策與契約規範。任何系統仍無法保證完全沒有安全風險，請妥善保管登入憑證。",
        ],
      },
      {
        title: "五、保存期間與您的權利",
        paragraphs: [
          "資料於提供服務、維持業務紀錄、履行法定保存義務及處理爭議所需期間內保存；目的消失且無其他保存必要時，將依資料性質辦理刪除或去識別化。停用或解除帳號綁定不等於所有業務紀錄立即刪除。",
          "您可依法請求查詢、閱覽、取得複製本、補充或更正您的個人資料，亦可請求停止蒐集、處理、利用或刪除。請聯絡所屬單位的人資或資訊窗口，由平台管理者確認身分與資料範圍後處理；依法仍須保存或有其他合法事由者，將說明限制原因。",
        ],
      },
      {
        title: "六、政策更新與聯絡方式",
        paragraphs: [
          "本政策會依服務及法令變更調整，更新版本與日期公布於本頁；涉及重大變更時，將透過適當方式通知。若您對資料處理有疑問，或需行使個人資料權利，請透過所屬單位的人資或資訊窗口聯絡瑞香平台管理者。",
        ],
      },
    ],
  },
  terms: {
    introduction: "歡迎使用瑞香內部系統整合平台及員工 HR 站（以下合稱「本平台」）。本條款說明本平台的使用規則與雙方責任，請在使用前閱讀；如有疑問，請先聯絡資訊窗口。",
    sections: [
      {
        title: "一、適用範圍與使用資格",
        paragraphs: [
          "本平台提供客戶、倉儲、營運報表、會計、人事及 AI 助理等內部管理功能，僅限經邀請、開通及授權的同仁或合作人員，在其職務與授權範圍內使用。取得帳號不代表可以存取所有模組或資料。",
          "本條款不取代您的勞動契約、合作契約、公司工作規則或依法享有的權利。各項作業仍應遵循適用法令及經合法訂定的內部規範；不得以本條款限制法律不得預先拋棄的權利。",
        ],
      },
      {
        title: "二、帳號與安全責任",
        paragraphs: [
          "請使用本人獲授權的帳號，提供正確資料並妥善保管密碼、登入裝置及驗證資訊，不得出借帳號、冒用他人身分或規避權限限制。共用或不再使用的裝置應主動登出。",
          "如發現帳號遭冒用、裝置遺失、資料外洩或其他安全異常，請立即通知資訊窗口。管理者得依職務異動、合作關係或安全需要調整權限、停用帳號或撤銷裝置授權；帳號停用不免除依法應提供的資料或給付義務。",
        ],
      },
      {
        title: "三、資料使用與操作規範",
        paragraphs: [
          "您僅得為獲授權的業務目的查詢、輸入、下載或分享資料，並應確認有權提供所上傳的內容。不得擅自匯出個人資料、對外揭露營業秘密、上傳違法內容、干擾系統或嘗試存取未獲授權的資料。",
          "送出資料、執行批次作業、匯入報表或核准單據前，請確認對象、期間與內容。本平台可能保存必要的操作紀錄，以利問題排查、帳務核對及責任釐清；發現錯誤時請依更正流程處理，不得竄改或隱匿紀錄。",
        ],
      },
      {
        title: "四、外部整合與 AI 輔助",
        paragraphs: [
          "Google、LINE、電商、儲存及其他外部整合的可用性，受各供應商的服務條款、授權範圍及運作狀況影響。本平台不因您登入而取得外部帳號的所有權限，需另行授權的功能會依其實際授權範圍運作。",
          "AI 助理的回答、報表分析及計算結果可能不完整或有誤，應由有權責的人員確認，不得直接取代人事、薪資、會計或法律判斷。顯示草稿或對話回覆不代表單據已正式送出或核准，請以系統實際單據狀態及核准紀錄為準。",
        ],
      },
      {
        title: "五、服務維護與責任",
        paragraphs: [
          "本平台可能因維護、更新、網路故障、外部服務異常或安全事件而暫停或調整功能；可預先安排的重大維護將以適當方式通知。遇到影響出勤、薪資或其他必要作業的異常時，請聯絡權責窗口，依備援流程辦理。",
          "本平台將依適用法令及契約負擔應負的責任。本條款不免除因故意或重大過失所生的責任，亦不排除其他依法不得限制或免除的責任。",
        ],
      },
      {
        title: "六、智慧財產與保密",
        paragraphs: [
          "本平台的程式、介面、商標與相關內容，由其合法權利人享有權利；使用本平台不表示取得超出業務需要的使用、重製或散布授權。您提供的資料不因上傳而移轉所有權，但可在提供本平台服務及相關業務所需範圍內處理。",
          "您因使用本平台接觸的個人資料、營運資料及機密資訊，應依適用法令及相關契約保密，不得在未經授權的情況下對外公開或移作其他用途。",
        ],
      },
      {
        title: "七、條款更新、準據法與聯絡",
        paragraphs: [
          "本條款如有調整，將於本頁公布更新版本與日期，重大變更另以適當方式通知；依法需要另外告知或取得同意者，將另行辦理，不以持續使用概括取代所有必要同意。",
          "本條款以中華民國（臺灣）法律為準據法。發生爭議時，請先聯絡所屬單位或資訊窗口協調；無法解決時，依適用法律所定的程序及管轄處理。如對本條款有疑問，請透過所屬單位的資訊窗口聯絡瑞香平台管理者。",
        ],
      },
    ],
  },
};

const LEGAL_LINK = "inline-flex min-h-11 items-center justify-center rounded-full px-3 text-[13px] text-muted underline decoration-line underline-offset-4 hover:bg-brand/7 hover:text-brand-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export function LegalLinks({ current }: { current?: LegalDocumentKind }) {
  return (
    <nav aria-label="政策與條款" className="flex flex-wrap items-center justify-center gap-x-1">
      {(Object.keys(LEGAL_DOCUMENTS) as LegalDocumentKind[]).map((kind) => (
        <a key={kind} href={LEGAL_DOCUMENTS[kind].path} className={LEGAL_LINK} aria-current={current === kind ? "page" : undefined}>
          {LEGAL_DOCUMENTS[kind].title}
        </a>
      ))}
    </nav>
  );
}

export function LegalDocument({ kind }: { kind: LegalDocumentKind }) {
  const { title } = LEGAL_DOCUMENTS[kind];
  const { introduction, sections } = DOCUMENT_CONTENT[kind];

  return (
    <main className="min-h-screen px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <a href="/login" className={LEGAL_LINK}>返回登入</a>
        <article aria-labelledby="legal-title" className="mt-4 rounded-[14px] border border-line bg-paper p-6 shadow-panel sm:p-10">
          <header className="border-b border-soft-line pb-6">
            <p className="m-0 text-[13px] text-muted">瑞香 Ruei Siang · 內部系統</p>
            <h1 id="legal-title" className="mt-2 mb-3 text-[28px] font-semibold text-ink">{title}</h1>
            <p className="m-0 text-[13px] text-muted">最後更新：<time dateTime="2026-12-09">2026 年 12 月 9 日</time></p>
          </header>
          <p className="mt-6 mb-0 text-[15px] leading-7 text-ink">{introduction}</p>
          {sections.map((section) => (
            <section key={section.title} className="mt-8">
              <h2 className="m-0 text-[18px] font-semibold text-ink">{section.title}</h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph} className="mt-3 mb-0 text-[15px] leading-7 text-ink">{paragraph}</p>
              ))}
            </section>
          ))}
        </article>
        <footer className="mt-5"><LegalLinks current={kind} /></footer>
      </div>
    </main>
  );
}
