import { colorScheme } from "nativewind";
import { I18nManager } from "react-native";
import { settings } from "./storage";

/**
 * Arabic-first bilingual UI. RTL note (documented, not surprising):
 * switching direction requires I18nManager.forceRTL + an app reload —
 * React Native cannot flip layout direction live. We persist the choice
 * and apply it on next launch; the settings screen says so explicitly.
 */
export type Locale = "ar" | "en";

const ar = {
  bookings: "حجوزاتي",
  newBooking: "حجز جديد",
  settings: "الإعدادات",
  title: "العنوان",
  slot: "الموعد",
  create: "احجز الآن",
  cancel: "إلغاء الحجز",
  syncNow: "مزامنة الآن",
  pending: "قيد المزامنة",
  confirmed: "مؤكد",
  rejected: "مرفوض — الموعد ممتلئ",
  cancelled: "ملغي",
  empty: "لا حجوزات بعد. احجز أول موعد.",
  seatsLeft: "مقاعد متبقية",
  offlineNote: "يعمل دون اتصال — تتم المزامنة عند عودة الشبكة",
  theme: "المظهر",
  language: "اللغة",
  restartNote: "تبديل الاتجاه (RTL) يطبق بعد إعادة تشغيل التطبيق",
  notifications: "الإشعارات",
  enableNotifications: "تفعيل الإشعارات",
  signIn: "تسجيل الدخول",
  signOut: "تسجيل الخروج",
  email: "البريد الإلكتروني",
  password: "كلمة المرور",
  name: "الاسم",
  createAccount: "إنشاء حساب",
  notFoundTitle: "الصفحة دي مش موجودة",
  notFoundBody: "يمكن الرابط اتغير. ارجع للرئيسية وكمل من هناك.",
  errorTitle: "حصل خطأ عندنا",
  errorBody: "المشكلة من عندنا مش منك. جرب تاني.",
  backHome: "العودة للرئيسية",
  retry: "إعادة المحاولة",
  passwordHint: "12 حرفًا على الأقل، وليست بريدك أو اسمك",
  passwordWeak: "ضعيفة", passwordFair: "مقبولة", passwordGood: "جيدة", passwordStrong: "قوية",
  light: "فاتح", dark: "داكن", system: "النظام",
  loading: "جارٍ التحميل…",
  loadError: "تعذر تحميل البيانات",
  noSlots: "لا مواعيد متاحة حاليًا",
  noSlotsBody: "اسحب للتحديث أو حاول بعد قليل.",
  refresh: "تحديث",
  syncFailed: "لم تتم المزامنة بعد — بياناتك محفوظة على الجهاز وستُرسل عند عودة الاتصال",
  retrySync: "إعادة المزامنة الآن",
  discardFailed: "تجاهل العمليات العالقة",
  failedOps: "عمليات عالقة",
  forgotPassword: "نسيت كلمة المرور؟",
  resetPassword: "إعادة تعيين كلمة المرور",
  sendResetLink: "إرسال رابط الاستعادة",
  resetSent: "إن كان البريد مسجلًا لدينا، سيصلك رابط إعادة التعيين.",
  newPassword: "كلمة المرور الجديدة",
  passwordUpdated: "تم تحديث كلمة المرور. سجل الدخول الآن.",
  haveAccount: "لدي حساب بالفعل",
  noAccount: "ليس لدي حساب",
  invalidCredentials: "البريد أو كلمة المرور غير صحيحة",
  authFailed: "تعذر إتمام العملية. تحقق من الاتصال وحاول مجددًا.",
  emailInvalid: "أدخل بريدًا إلكترونيًا صحيحًا",
  nameRequired: "أدخل الاسم",
  showPassword: "إظهار كلمة المرور",
  hidePassword: "إخفاء كلمة المرور",
  signedInAs: "مسجل الدخول باسم",
  signInToSync: "سجل الدخول لمزامنة حجوزاتك بين الأجهزة. دون حساب تبقى الحجوزات على هذا الجهاز فقط.",
  sendTestPush: "إرسال إشعار تجريبي",
  pushRegistered: "الإشعارات مفعلة على هذا الجهاز",
  pushDenied: "تم رفض إذن الإشعارات من إعدادات الجهاز",
  pushNotDevice: "الإشعارات تحتاج جهازًا حقيقيًا لا محاكيًا",
  pushNoProject: "الإشعارات غير مهيأة في هذا البناء (ينقص معرف مشروع EAS)",
  pushError: "تعذر تفعيل الإشعارات",
  pushSent: "تم إرسال الإشعار التجريبي",
  pushNone: "لا أجهزة مسجلة لهذا الحساب بعد — فعّل الإشعارات أولًا",
  titleRequired: "أدخل عنوانًا من حرفين على الأقل",
  slotRequired: "اختر موعدًا",
  bookNow: "احجز موعدًا",
  invoices: "الفواتير",
  monthIncome: "دخل الشهر",
  dueAmount: "مستحق",
  overdueAmount: "متأخر",
  clients: "العملاء",
  addClient: "إضافة عميل",
  clientName: "اسم العميل",
  clientPhone: "رقم الواتساب",
  searchInvoices: "ابحث بالعميل أو الرقم أو البند",
  newInvoice: "فاتورة جديدة",
  lineDescription: "البند",
  quantity: "الكمية",
  unitPrice: "سعر الوحدة",
  addLine: "إضافة بند",
  discountPercent: "خصم %",
  taxPercent: "ضريبة %",
  dueDate: "تاريخ الاستحقاق",
  createDraft: "حفظ مسودة",
  createAndSend: "إنشاء وإرسال",
  sendInvoice: "إرسال الفاتورة",
  recordPayment: "تسجيل دفعة",
  paymentAmount: "مبلغ الدفعة",
  whatsappReminder: "تذكير واتساب",
  alreadyReminded: "اتبعت تذكير النهارده خلاص",
  invoiceDraft: "مسودة",
  invoiceSent: "مرسلة",
  invoicePaid: "مدفوعة",
  invoiceOverdue: "متأخرة",
  invoiceCancelled: "ملغية",
  remaining: "المتبقي",
  total: "الإجمالي",
  selectClient: "اختر عميلًا",
  noClients: "لا عملاء بعد. أضف أول عميل.",
  noInvoices: "لا فواتير بعد. أنشئ أول فاتورة.",
  invoiceNumber: "فاتورة رقم",
  localNumberNote: "رقم محلي حتى تتم المزامنة",
  paymentFailed: "الدفعة أكبر من المتبقي أو الفاتورة مش مرسلة",
  invalidAmount: "أدخل مبلغًا صحيحًا أكبر من صفر",
  invalidDueDate: "أدخل تاريخًا بصيغة YYYY-MM-DD",
  formInvalid: "راجع الحقول: عميل وبند واحد على الأقل بسعر صحيح",
  notificationsInbox: "صندوق الإشعارات",
  markAllRead: "تعليم الكل كمقروء",
  noNotifications: "لا إشعارات بعد",
  notificationPrefs: "تفضيلات الإشعارات",
  channelInbox: "الصندوق",
  channelPush: "Push",
  channelWhatsapp: "واتساب",
  categoryInvoice: "الفواتير",
  categoryPayment: "الدفعات",
  categoryReminder: "التذكيرات",
  categorySync: "المزامنة",
  categorySystem: "النظام",
  unread: "غير مقروء",
} as const;

const en: Record<keyof typeof ar, string> = {
  bookings: "My bookings",
  newBooking: "New booking",
  settings: "Settings",
  title: "Title",
  slot: "Slot",
  create: "Book now",
  cancel: "Cancel booking",
  syncNow: "Sync now",
  pending: "Syncing…",
  confirmed: "Confirmed",
  rejected: "Rejected — slot full",
  cancelled: "Cancelled",
  empty: "No bookings yet. Book your first slot.",
  seatsLeft: "seats left",
  offlineNote: "Works offline — syncs when the network returns",
  theme: "Theme",
  language: "Language",
  restartNote: "Direction (RTL) applies after restarting the app",
  notifications: "Notifications",
  enableNotifications: "Enable notifications",
  signIn: "Sign in",
  signOut: "Sign out",
  email: "Email",
  password: "Password",
  name: "Name",
  createAccount: "Create account",
  notFoundTitle: "This page does not exist",
  notFoundBody: "The link may have changed. Head back home.",
  errorTitle: "Something broke on our side",
  errorBody: "The problem is on us, not you. Try again.",
  backHome: "Back to home",
  retry: "Try again",
  passwordHint: "At least 12 characters, not your email or name",
  passwordWeak: "Weak", passwordFair: "Fair", passwordGood: "Good", passwordStrong: "Strong",
  light: "Light", dark: "Dark", system: "System",
  loading: "Loading…",
  loadError: "Could not load data",
  noSlots: "No slots available right now",
  noSlotsBody: "Pull to refresh or try again shortly.",
  refresh: "Refresh",
  syncFailed: "Not synced yet — your data is saved on this device and will send when the connection returns",
  retrySync: "Retry sync now",
  discardFailed: "Discard stuck operations",
  failedOps: "stuck operations",
  forgotPassword: "Forgot password?",
  resetPassword: "Reset password",
  sendResetLink: "Send reset link",
  resetSent: "If that email is registered, a reset link is on its way.",
  newPassword: "New password",
  passwordUpdated: "Password updated. Sign in now.",
  haveAccount: "I already have an account",
  noAccount: "I don't have an account",
  invalidCredentials: "Incorrect email or password",
  authFailed: "Something went wrong. Check your connection and try again.",
  emailInvalid: "Enter a valid email address",
  nameRequired: "Enter your name",
  showPassword: "Show password",
  hidePassword: "Hide password",
  signedInAs: "Signed in as",
  signInToSync: "Sign in to sync your bookings across devices. Without an account, bookings stay on this device only.",
  sendTestPush: "Send test push",
  pushRegistered: "Notifications are on for this device",
  pushDenied: "Notification permission was denied in device settings",
  pushNotDevice: "Notifications need a physical device, not a simulator",
  pushNoProject: "Notifications are not configured in this build (missing EAS project id)",
  pushError: "Could not enable notifications",
  pushSent: "Test push sent",
  pushNone: "No devices registered for this account yet — enable notifications first",
  titleRequired: "Enter a title of at least 2 characters",
  slotRequired: "Choose a slot",
  bookNow: "Book a slot",
  invoices: "Invoices",
  monthIncome: "Month income",
  dueAmount: "Due",
  overdueAmount: "Overdue",
  clients: "Clients",
  addClient: "Add client",
  clientName: "Client name",
  clientPhone: "WhatsApp number",
  searchInvoices: "Search client, number, or line",
  newInvoice: "New invoice",
  lineDescription: "Line item",
  quantity: "Qty",
  unitPrice: "Unit price",
  addLine: "Add line",
  discountPercent: "Discount %",
  taxPercent: "Tax %",
  dueDate: "Due date",
  createDraft: "Save draft",
  createAndSend: "Create and send",
  sendInvoice: "Send invoice",
  recordPayment: "Record payment",
  paymentAmount: "Payment amount",
  whatsappReminder: "WhatsApp reminder",
  alreadyReminded: "Already reminded today",
  invoiceDraft: "Draft",
  invoiceSent: "Sent",
  invoicePaid: "Paid",
  invoiceOverdue: "Overdue",
  invoiceCancelled: "Cancelled",
  remaining: "Remaining",
  total: "Total",
  selectClient: "Select a client",
  noClients: "No clients yet. Add your first client.",
  noInvoices: "No invoices yet. Create your first invoice.",
  invoiceNumber: "Invoice #",
  localNumberNote: "Local number until synced",
  paymentFailed: "Payment exceeds the remaining amount or invoice is not sent",
  invalidAmount: "Enter a valid amount greater than zero",
  invalidDueDate: "Enter a date as YYYY-MM-DD",
  formInvalid: "Check the fields: a client and at least one valid line",
  notificationsInbox: "Notifications inbox",
  markAllRead: "Mark all read",
  noNotifications: "No notifications yet",
  notificationPrefs: "Notification preferences",
  channelInbox: "Inbox",
  channelPush: "Push",
  channelWhatsapp: "WhatsApp",
  categoryInvoice: "Invoices",
  categoryPayment: "Payments",
  categoryReminder: "Reminders",
  categorySync: "Sync",
  categorySystem: "System",
  unread: "unread",
};

export function getLocale(): Locale {
  return settings.get("locale") === "en" ? "en" : "ar";
}

export function setLocale(locale: Locale): void {
  settings.set("locale", locale);
  applyDirection(locale);
}

function applyDirection(locale: Locale): void {
  I18nManager.allowRTL(true);
  I18nManager.forceRTL(locale === "ar");
}

export type ThemeMode = "light" | "dark" | "system";

export function getTheme(): ThemeMode {
  const v = settings.get("theme");
  return v === "light" || v === "dark" ? v : "system";
}

export function setTheme(mode: ThemeMode): void {
  settings.set("theme", mode);
  colorScheme.set(mode);
}

/**
 * Restore persisted locale/direction/theme at startup. Called once at
 * module scope in app/_layout.tsx BEFORE first render, so RTL and the
 * chosen theme are correct from the first frame (previously the theme
 * was saved but never restored, and RTL only applied when toggled).
 * Note: forceRTL takes visual effect on the next app start if the
 * direction changed since the native side last ran — the settings
 * screen says so.
 */
export function applyPersistedPreferences(): void {
  applyDirection(getLocale());
  colorScheme.set(getTheme());
}

export function t(key: keyof typeof ar): string {
  return (getLocale() === "ar" ? ar : en)[key];
}
