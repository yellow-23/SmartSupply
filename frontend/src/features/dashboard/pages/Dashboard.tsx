import { Target, AlertTriangle, ClipboardList, Activity, RefreshCw, Upload, FileDown, Zap, Sparkles } from "lucide-react";
import BrandLoader from "../../../shared/ui/BrandLoader";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { listBusinesses } from "../../../shared/api/data";
import { KpiCard } from "../components/KpiCard";
import AlertsSummaryPanel from "../components/AlertsSummaryPanel";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import api from "../../../shared/api/axios.instance";
import { useAuthStore, useActiveBusinessId, useActiveStoreNbr } from "../../auth/store/authStore";
import { exportAlerts } from "../../inventory/api/inventory";
import { downloadBlob } from "../../../shared/lib/utils";
import { exportStoreForecast, exportFileName, ExportFormat } from "../../forecast/api/forecast";

interface DashboardKPIs {
  mape_global: number | null;
  skus_en_alerta: number;
  ordenes_pendientes: number;
  nivel_servicio: number | null;
}

interface ChartPoint {
  date: string;
  real: number | null;
  forecast: number | null;
}

async function fetchKPIs(businessId: number | null, storeNbr: number): Promise<DashboardKPIs> {
  const { data } = await api.get("/dashboard/kpis", { params: { business_id: businessId, store_nbr: storeNbr } });
  return data;
}

interface ChartData {
  points: ChartPoint[];
  forecast_skus: string[];
  total_skus: number;
}

async function fetchChartData(businessId: number | null, family?: string | null): Promise<ChartData> {
  const { data } = await api.get("/dashboard/chart-data", { params: { business_id: businessId, ...(family ? { family } : {}) } });
  return data;
}

// chart-data entrega las fechas como "28 Dec" (meses en inglés): se muestran en español
const MONTHS_ES: Record<string, string> = {
  Jan: "Ene", Feb: "Feb", Mar: "Mar", Apr: "Abr", May: "May", Jun: "Jun",
  Jul: "Jul", Aug: "Ago", Sep: "Sep", Oct: "Oct", Nov: "Nov", Dec: "Dic",
};
const esDate = (d: string) => d.replace(/\b[A-Z][a-z]{2}\b/, (m) => MONTHS_ES[m] ?? m);

interface StoreForecast {
  store_nbr: number;
  unit: "CLP" | "units";
  model_used: string;
  wape: number | null;
  horizon_days: number;
  points: ChartPoint[];
}

async function fetchStoreForecast(businessId: number | null, storeNbr: number, horizon: number): Promise<StoreForecast> {
  const { data } = await api.get("/dashboard/store-forecast", {
    params: { business_id: businessId, store_nbr: storeNbr, horizon_days: horizon },
  });
  return data;
}

const MODEL_NAMES: Record<string, string> = { arima: "ARIMA", prophet: "Prophet", xgboost: "XGBoost", lstm: "LSTM" };
const fmtCompactCLP = (v: number) =>
  v >= 1_000_000 ? `$${(v / 1_000_000).toLocaleString("es-CL", { maximumFractionDigits: 1 })}M`
  : v >= 1_000 ? `$${Math.round(v / 1_000).toLocaleString("es-CL")}k` : `$${Math.round(v)}`;
const fmtShortDate = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "short" });

const quickActions = [
  { label: "Predecir demanda", icon: RefreshCw, href: "/forecasting" },
  { label: "Subir más ventas",  icon: Upload,   href: "/ingest" },
  { label: "Exportar alertas (Excel)", icon: FileDown, href: null },
];

export default function Dashboard() {
  const navigate = useNavigate();
  const user = useAuthStore(s => s.user);
  const businessId = useActiveBusinessId();
  const storeNbr = useActiveStoreNbr();
  const [horizon, setHorizon] = useState<14 | 30>(14);
  const [selectedSku, setSelectedSku] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const downloadStoreForecast = async (format: ExportFormat) => {
    setExporting(format);
    try {
      downloadBlob(await exportStoreForecast(businessId, storeNbr, horizon, format), exportFileName("venta_total_tienda", format));
    } finally {
      setExporting(null);
    }
  };
  const { data: businesses = [] } = useQuery({ queryKey: ["businesses", user?.id], queryFn: listBusinesses, enabled: !!user });
  const business = businesses.find(b => b.id === businessId);
  const businessIncomplete = business?.my_role === "owner" && (!business.rut || !business.city || !business.address);

  const {
    data: kpis,
    isLoading: kpisLoading,
    isError: kpisError,
  } = useQuery<DashboardKPIs>({
    queryKey: ["dashboard", "kpis", user?.id, businessId, storeNbr],
    queryFn: () => fetchKPIs(businessId, storeNbr),
    staleTime: 300_000,
    refetchInterval: 300_000,
    enabled: !!user,
  });

  // Solo para saber si el negocio ya tiene ventas (onboarding vs tablero)
  const {
    data: chart,
    isLoading: chartLoading,
    isSuccess: chartLoaded,
  } = useQuery<ChartData>({
    queryKey: ["dashboard", "chart-data", user?.id, businessId],
    queryFn: () => fetchChartData(businessId),
    staleTime: 300_000,
    refetchOnMount: "always", // la lista de predicciones por producto cambia al correr Predecir demanda
    enabled: !!user,
  });
  const isEmptyState = chartLoaded && (chart?.points.length ?? 0) === 0;

  // Predicción de un producto ya calculada en "Predecir demanda" (vive en la caché del servidor, ~1 h).
  // Solo se puede elegir lo que el servidor reporta como disponible.
  const activeSku = selectedSku && chart?.forecast_skus.includes(selectedSku) ? selectedSku : null;
  const skuChart = useQuery<ChartData>({
    queryKey: ["dashboard", "chart-sku", user?.id, businessId, activeSku],
    queryFn: () => fetchChartData(businessId, activeSku),
    enabled: !!user && !!activeSku,
    staleTime: 60_000,
    retry: false,
  });
  const skuPoints = skuChart.data?.points ?? [];
  // Si la caché expiró entre listar y consultar, el servidor devuelve la venta total sin proyección: no se muestra
  const skuUnavailable =
    !!activeSku && !skuChart.isLoading && (skuChart.isError || !skuPoints.some((p) => p.forecast != null && p.real == null));
  const fmtPlain = (v: number) => Math.round(v).toLocaleString("es-CL");

  // Proyeccion de la venta total de la ubicacion activa (AMS sobre la suma de todos los productos)
  const storeForecast = useQuery<StoreForecast>({
    queryKey: ["dashboard", "store-forecast", businessId, storeNbr, horizon],
    queryFn: () => fetchStoreForecast(businessId, storeNbr, horizon),
    enabled: !!user && chartLoaded && !isEmptyState,
    staleTime: 30 * 60_000,
    gcTime: 60 * 60_000, // al volver al Dashboard se muestra al tiro, sin cargador
    placeholderData: keepPreviousData, // al pasar de 14 a 30 dias se ve la anterior mientras calcula
    retry: false,
  });
  const sf = storeForecast.data;
  const isCLP = sf?.unit === "CLP";
  const fmtValue = (v: number) => (isCLP ? fmtCompactCLP(v) : Math.round(v).toLocaleString("es-CL"));
  const forecastError = (storeForecast.error as any)?.response?.data?.detail;

  const fmt = (v: number | null | undefined, suffix = "") =>
    v == null ? "—" : `${v.toLocaleString("es-CL")}${suffix}`;

  // Hasta saber si el negocio tiene ventas no se muestra ni el tablero ni el onboarding
  if (chartLoading) {
    return <BrandLoader label="Cargando tu negocio..." className="min-h-[60vh]" />;
  }

  // ─── Onboarding: usuario sin ventas cargadas ──────────────────────────────
  if (isEmptyState) {
    return (
      <div className="flex items-center justify-center min-h-[70vh]">
        <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-12 max-w-xl text-center space-y-6">
          <div className="w-20 h-20 bg-orange-50 rounded-2xl flex items-center justify-center mx-auto">
            <Sparkles className="w-10 h-10 text-orange-600" />
          </div>
          <div className="space-y-2">
            <h2 className="text-3xl font-bold text-gray-800">
              Hola {user?.name?.split(" ")[0] ?? "bienvenido"} 👋
            </h2>
            <p className="text-gray-500 text-base">
              Para empezar, sube tu primer archivo de ventas. Stocky se encarga de leer fotos, Excel o PDFs y dejar todo ordenado.
            </p>
          </div>
          <button
            onClick={() => navigate("/ingest")}
            className="px-7 py-3 bg-orange-600 text-white rounded-xl font-bold text-base hover:opacity-90 transition-all active:scale-[0.97] inline-flex items-center gap-2"
          >
            <Upload className="w-5 h-5" />
            Subir mis ventas
          </button>
          <p className="text-xs text-gray-400">
            Una vez que cargues tus datos podrás ver tu dashboard y predecir tu demanda.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {businessIncomplete && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800 flex flex-wrap items-center justify-between gap-2">
          <span>A {business!.name} le faltan datos (RUT, ciudad o dirección) que van en tus órdenes de compra.</span>
          <Link to="/negocio" className="font-semibold underline">Completar ahora</Link>
        </div>
      )}
      {kpisError && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          No se pudo cargar los KPIs. Verifica que el backend esté activo.
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label="Error promedio (WAPE)"
          value={kpisLoading ? "…" : fmt(kpis?.mape_global, "%")}
          icon={<Target className="w-full h-full" />}
          delay={0}
        />
        <KpiCard
          label="SKUs en alerta"
          value={kpisLoading ? "…" : fmt(kpis?.skus_en_alerta)}
          icon={<AlertTriangle className="w-full h-full" />}
          valueClassName={kpis && kpis.skus_en_alerta > 0 ? "text-danger" : undefined}
          delay={0.03}
        />
        <KpiCard
          label="Órdenes pendientes"
          value={kpisLoading ? "…" : fmt(kpis?.ordenes_pendientes)}
          icon={<ClipboardList className="w-full h-full" />}
          delay={0.06}
        />
        <KpiCard
          label="Productos sin riesgo de quiebre"
          value={kpisLoading ? "…" : fmt(kpis?.nivel_servicio, "%")}
          icon={<Activity className="w-full h-full" />}
          delay={0.09}
        />
      </div>

      {/* Chart + Panel lateral */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <span className="text-sm font-semibold text-gray-700">
                {activeSku ?? `Venta total de la tienda ${isCLP ? "(CLP)" : sf ? "(unidades)" : ""}`}
              </span>
              <p className="text-xs text-gray-400">
                {activeSku
                  ? "Últimas 4 semanas y proyección calculada en Predecir demanda"
                  : sf
                  ? `Últimas 4 semanas y proyección a ${sf.horizon_days} días · ${MODEL_NAMES[sf.model_used] ?? sf.model_used}${sf.wape != null ? ` · ${sf.wape.toFixed(1)}% de error` : ""}`
                  : "Todos los productos de la ubicación activa"}
                {!activeSku && storeForecast.isPlaceholderData && (
                  <span className="ml-1 text-orange-600">· calculando {horizon} días...</span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-3 text-xs text-gray-500">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-primary inline-block" />
                  Real
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-accent inline-block" />
                  Proyectado
                </span>
              </div>
              {sf && !activeSku && (
                <div className="flex items-center gap-1">
                  {(["xlsx", "pdf"] as const).map(f => (
                    <button
                      key={f}
                      onClick={() => downloadStoreForecast(f)}
                      disabled={exporting !== null}
                      title={`Descargar la proyección en ${f === "pdf" ? "PDF" : "Excel"}`}
                      className="flex items-center gap-1 px-2 py-1.5 text-xs text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-60"
                    >
                      <FileDown className="w-3.5 h-3.5" />
                      {exporting === f ? "..." : f === "pdf" ? "PDF" : "Excel"}
                    </button>
                  ))}
                </div>
              )}
              <div className={`flex rounded-lg border border-gray-200 overflow-hidden text-xs ${activeSku ? "hidden" : ""}`} role="group" aria-label="Días a proyectar">
                {([14, 30] as const).map(h => (
                  <button
                    key={h}
                    onClick={() => setHorizon(h)}
                    aria-pressed={horizon === h}
                    className={`px-2.5 py-1.5 ${horizon === h ? "bg-orange-600 text-white" : "text-gray-600 hover:bg-gray-50"}`}
                  >
                    {h} días
                  </button>
                ))}
              </div>
            </div>
          </div>

          {chart && chart.forecast_skus.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-2 mb-3" role="group" aria-label="Elegir qué predicción ver">
              {[null, ...chart.forecast_skus].map((sku) => {
                const active = (activeSku ?? null) === sku;
                return (
                  <button
                    key={sku ?? "__store__"}
                    onClick={() => setSelectedSku(sku)}
                    aria-pressed={active}
                    title={sku ?? "Toda la tienda"}
                    className={`shrink-0 max-w-[200px] truncate px-3 py-1 text-xs rounded-full border transition-colors ${
                      active
                        ? "bg-orange-600 text-white border-orange-600"
                        : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                    }`}
                  >
                    {sku ?? "Toda la tienda"}
                  </button>
                );
              })}
            </div>
          )}

          {(activeSku ? skuChart.isLoading : storeForecast.isLoading) ? (
            <BrandLoader
              label={activeSku ? "Cargando la predicción..." : "Proyectando la venta de tu tienda..."}
              hint={activeSku ? undefined : "El sistema prueba varios modelos y elige el más preciso. La primera vez tarda unos segundos."}
              className="h-60"
            />
          ) : skuUnavailable ? (
            <div className="h-60 flex items-center justify-center text-center text-sm text-gray-400 px-6">
              No se pudo mostrar la proyección de este producto (puede haber expirado). Vuelve a correrla en Predecir demanda.
            </div>
          ) : !activeSku && forecastError ? (
            <div className="h-60 flex items-center justify-center text-center text-sm text-gray-400 px-6">
              {forecastError.message ?? "No se pudo calcular la proyección de la tienda."}
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <ComposedChart data={activeSku ? skuPoints : sf?.points ?? []} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradReal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1565C0" stopOpacity={0.15} />
                    <stop offset="95%" stopColor="#1565C0" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#F3F4F6" />
                <XAxis dataKey="date" tickFormatter={activeSku ? esDate : fmtShortDate} tick={{ fontSize: 11, fill: "#9CA3AF" }} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tickFormatter={activeSku ? fmtPlain : fmtValue} tick={{ fontSize: 11, fill: "#9CA3AF" }} tickLine={false} axisLine={false} width={56} />
                <Tooltip
                  contentStyle={{ border: "1px solid #E5E7EB", borderRadius: 8, fontSize: 12 }}
                  labelFormatter={(d) => (activeSku ? esDate(String(d)) : fmtShortDate(String(d)))}
                  formatter={(v: number) => (activeSku ? fmtPlain(v) : isCLP ? `$${Math.round(v).toLocaleString("es-CL")}` : `${Math.round(v).toLocaleString("es-CL")} uds`)}
                />
                <Area type="monotone" dataKey="real" stroke="#1565C0" strokeWidth={2} fill="url(#gradReal)" dot={false} name="Real" />
                <Line type="monotone" dataKey="forecast" stroke="#E65100" strokeWidth={2} strokeDasharray="4 3" dot={false} name="Proyectado" />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
        <div className="flex flex-col gap-4">
          <AlertsSummaryPanel />
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
            <div className="flex items-center gap-2 mb-4">
              <Zap className="w-4 h-4 text-accent" />
              <span className="text-sm font-semibold text-gray-700">Acciones rápidas</span>
            </div>
            <div className="space-y-1">
              {quickActions.map((action) => (
                <button
                  key={action.label}
                  onClick={() => action.href
                    ? navigate(action.href)
                    : businessId && exportAlerts(businessId).then(b => downloadBlob(b, `alertas_inventario_${businessId}.xlsx`))}
                  className="w-full flex items-center justify-between p-3 rounded-lg hover:bg-gray-50 transition-colors active:scale-[0.98] group"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-blue-900 flex items-center justify-center text-white">
                      <action.icon className="w-4 h-4" />
                    </div>
                    <span className="text-sm font-medium text-gray-700 group-hover:text-gray-900">
                      {action.label}
                    </span>
                  </div>
                  <span className="text-gray-300 group-hover:text-gray-400 text-xl leading-none">›</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
