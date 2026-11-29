import { useEffect, useRef, useState } from "react";
import BrandLoader from "../../../shared/ui/BrandLoader";
import { Upload, FileText, ImageIcon, CheckCircle, AlertTriangle, Loader2, Send, X, AlertCircle, Info, Plus } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import { Blobatar } from "@blobatar/react";
import "blobatar/motion.css";
import { useAuthStore, useActiveBusinessId, useActiveStoreNbr } from "../../auth/store/authStore";
import { useIngestStore } from "../store/ingestStore";
import { applyYear } from "../lib/applyYear";
import { previewIngest, confirmIngest, chatIngest, IngestPreview, ChatMessage, ChatResponse } from "../api/ingest";
import {
  listBusinesses, listBusinessStores, createBusiness, createBusinessStore, storeLabel,
  STORE_FORM_FIELDS, BUSINESS_FORM_FIELDS,
} from "../../../shared/api/data";
import FormModal from "../../../shared/ui/FormModal";

function inferFileType(name: string): "image" | "excel" | "pdf" {
  const n = name.toLowerCase();
  if (n.endsWith(".pdf")) return "pdf";
  if (/\.(jpe?g|png|webp)$/.test(n)) return "image";
  return "excel";
}

// Misma mascota que Stocky flotante: blanca sobre el naranjo de la marca
const STOCKY_PALETTE = { head: "#FFFFFF", eye: "#0F172A" };

const ACCEPTED = ".jpg,.jpeg,.png,.webp,.pdf,.xlsx,.xls,.csv";

export default function Ingest() {
  const user = useAuthStore(s => s.user);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState<"business" | "store" | null>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);

  const {
    step, setStep,
    preview, setPreview,
    fileName, setFileName,
    storeNbr, setStoreNbr,
    businessId, setBusinessId,
    chatMessages, setChatMessages,
    chatInput, setChatInput,
    salesUnit, setSalesUnit,
    successData, setSuccessData,
    reset,
  } = useIngestStore();

  // Destino efectivo: el elegido aqui o, por defecto, el negocio/ubicacion activos de la app
  const activeBusinessId = useActiveBusinessId();
  const activeStoreNbr = useActiveStoreNbr();
  const setActiveBusiness = useAuthStore(s => s.setActiveBusiness);
  const setActiveStore = useAuthStore(s => s.setActiveStore);
  const destBusinessId = businessId ?? activeBusinessId;
  const destStoreNbr = businessId == null ? activeStoreNbr : storeNbr;

  const businessesQuery = useQuery({ queryKey: ["businesses"], queryFn: listBusinesses });
  const destStoresQuery = useQuery({
    queryKey: ["stores", destBusinessId],
    queryFn: () => listBusinessStores(destBusinessId!),
    enabled: destBusinessId != null,
  });

  const newBusinessMut = useMutation({
    mutationFn: (values: Record<string, string>) => createBusiness(values as { name: string }),
    onSuccess: (biz) => {
      queryClient.invalidateQueries({ queryKey: ["businesses"] });
      setBusinessId(biz.id);
      setStoreNbr(1);
    },
  });

  const newStoreMut = useMutation({
    mutationFn: (values: Record<string, string>) => createBusinessStore(destBusinessId!, values as { name: string }),
    onSuccess: (store) => {
      queryClient.invalidateQueries({ queryKey: ["stores", destBusinessId] });
      setBusinessId(destBusinessId);
      setStoreNbr(store.store_nbr);
    },
  });

  const previewMut = useMutation({
    mutationFn: (file: File) => previewIngest(file),
    onSuccess: (data) => {
      setPreview(data);
      setStep("preview");
      setChatMessages([]);
      // Si el archivo tiene ambas columnas (unidades + revenue CLP), siempre 'units'
      const hasBothCols = data.records.some((r: IngestRecord) => r.revenue != null);
      setSalesUnit(hasBothCols ? "units" : data.sales_unit_detected === "CLP" ? null : "units");
    },
  });

  const chatMut = useMutation({
    // source = la vista previa con la que se hizo la pregunta: si el usuario canceló o cambió de archivo, se descarta la respuesta
    mutationFn: ({ messages, summary }: { messages: ChatMessage[]; summary: string; source: IngestPreview | null }) =>
      chatIngest(messages, summary, destBusinessId, destStoreNbr),
    onSuccess: (res: ChatResponse, { messages, source }) => {
      if (useIngestStore.getState().preview !== source) return;
      // Stocky pone [AÑO:2026] cuando el usuario le dice el año correcto de las fechas: se corrige la vista previa
      // Solo vale si es la última línea de la respuesta Y el último mensaje del usuario menciona ese mismo año
      // (nunca en la primera respuesta automática): así el modelo no puede reescribir fechas por su cuenta
      const tagMatch = /(?:^|\n)\s*\[AÑO:(\d{4})\]\s*$/.exec(res.reply);
      const lastUser = messages[messages.length - 1];
      const userAskedYear =
        !!tagMatch && messages.length > 1 && lastUser?.role === "user" && new RegExp(`\\b${tagMatch[1]}\\b`).test(lastUser.content);
      const yearTag = userAskedYear ? tagMatch : null;
      let reply = res.reply.replace(/\[AÑO:\d{4}\]/g, "").trim();
      if (yearTag && preview && confirmMut.isPending) {
        reply += "\n\nNo cambié las fechas porque la carga ya se estaba confirmando.";
      } else if (yearTag && preview) {
        const result = applyYear(preview, Number(yearTag[1]));
        if (result.ok) {
          setPreview(result.preview);
          reply += `\n\nListo: fechas actualizadas al año ${yearTag[1]} (de ${result.rangeStart} a ${result.rangeEnd}).`;
        } else {
          reply += `\n\n${result.error}`;
        }
      }
      setChatMessages([...messages, { role: "assistant", content: reply }]);
      if (res.trigger_confirm && preview && !yearTag) {
        confirmMut.mutate();
      }
    },
  });

  function buildPreviewSummary(p: IngestPreview): string {
    const issuesText = p.quality_issues.length > 0
      ? p.quality_issues.map((i: { severity: string; message: string }) => `[${i.severity}] ${i.message}`).join(" | ")
      : "ninguno";
    return `Archivo procesado. ${p.records_found} registros extraídos (tipo: ${p.data_type}; ventas: ${p.records.length}, catálogo: ${p.product_records.length}, stock: ${p.stock_records.length}). Rango: ${p.date_range_start} a ${p.date_range_end}. Productos: ${p.families_detected.join(", ")}. Advertencias: ${p.warnings.length > 0 ? p.warnings.join(" | ") : "ninguna"}. Problemas de calidad detectados: ${issuesText}.`;
  }

  useEffect(() => {
    if (step === "preview" && preview && chatMessages.length === 0) {
      const summary = buildPreviewSummary(preview);
      const issuesPart = preview.quality_issues.length > 0
        ? ` Problemas de calidad detectados: ${preview.quality_issues.map(q => `[${q.severity}] ${q.message}`).join(" | ")}`
        : "";
      const firstMsg: ChatMessage = {
        role: "user",
        content: `Extracción completada. ${preview.records_found} registros, productos: ${preview.families_detected.join(", ")}, rango ${preview.date_range_start} a ${preview.date_range_end}.${preview.warnings.length > 0 ? ` Advertencias: ${preview.warnings.join(" | ")}` : " Sin advertencias."}${issuesPart} Preséntame el resumen y dime si debo hacer algo antes de confirmar.`,
      };
      const msgs = [firstMsg];
      setChatMessages(msgs);
      chatMut.mutate({ messages: msgs, summary, source: preview });
    }
  }, [step, preview]);

  useEffect(() => {
    // scrollIntoView movia toda la pagina (y el input) en cada mensaje; solo se desplaza el chat
    const box = chatBottomRef.current?.parentElement;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [chatMessages]);

  // El estado de ingesta es global: si se vuelve a esta pagina despues de una carga exitosa,
  // empezar de cero en vez de quedar pegado en la pantalla de exito.
  useEffect(() => {
    if (useIngestStore.getState().step === "success") handleReset();
  }, []);

  function goToDashboard() {
    handleReset();
    navigate("/dashboard");
  }

  // Tras cargar datos, refrescar todo lo que depende de ventas/stock/catalogo y llevar al Inicio
  useEffect(() => {
    if (step !== "success") return;
    for (const key of ["dashboard", "forecast", "products", "orders", "ingests", "sales", "stores", "businesses"]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
    queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("inventory") });
    const timer = setTimeout(goToDashboard, 2500);
    return () => clearTimeout(timer);
  }, [step]);

  function sendChat() {
    if (!chatInput.trim() || !preview) return;
    const userMsg: ChatMessage = { role: "user", content: chatInput.trim() };
    const updated = [...chatMessages, userMsg];
    setChatMessages(updated);
    setChatInput("");
    chatMut.mutate({ messages: updated, summary: buildPreviewSummary(preview), source: preview });
  }

  const confirmMut = useMutation({
    mutationFn: () => confirmIngest(
      preview!.records,
      destStoreNbr,
      destBusinessId ?? 1,
      salesUnit ?? "units",
      fileName,
      inferFileType(fileName),
      (preview!.data_type ?? "sales") as "sales" | "stock" | "products" | "workbook",
      preview!.stock_records ?? [],
      preview!.product_records ?? [],
    ),
    onSuccess: (data) => {
      // La app pasa a trabajar en el negocio/ubicacion donde quedaron los datos
      setActiveBusiness(destBusinessId!);
      setActiveStore(destStoreNbr);
      setSuccessData({ loaded: data.records_loaded, families: data.families, start: data.date_range_start, end: data.date_range_end });
      setStep("success");
    },
  });

  function handleFile(file: File) {
    setFileName(file.name);
    previewMut.mutate(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  function handleReset() {
    reset();
    previewMut.reset();
    confirmMut.reset();
  }

  const previewError = previewMut.error as any;
  const confirmError = confirmMut.error as any;
  const hasBothCols = preview?.records.some(r => r.revenue != null) ?? false;

  const destBusinessName = businessesQuery.data?.find(b => b.id === destBusinessId)?.name ?? "tu negocio";
  const destStore = destStoresQuery.data?.find(s => s.store_nbr === destStoreNbr);
  const destStoreLabel = destStore ? storeLabel(destStore) : `Ubicación ${destStoreNbr}`;

  const destinationCard = (
      <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 space-y-3">
        <div>
          <p className="text-sm font-semibold text-gray-800">¿Para qué negocio son estos datos?</p>
          <p className="text-xs text-gray-400">Parte con el negocio en que estás trabajando. Si la carga es de otro, cámbialo o crea uno nuevo.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={destBusinessId ?? ""}
            onChange={e => { setBusinessId(Number(e.target.value)); setStoreNbr(1); }}
            className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/30"
          >
            {businessesQuery.data?.map(b => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setCreating("business")}
            className="flex items-center gap-1 px-3 py-2 text-sm text-orange-600 hover:bg-orange-50 rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" /> Nuevo negocio
          </button>

          {destBusinessId != null && (
            <select
              value={destStoreNbr}
              onChange={e => { setBusinessId(destBusinessId); setStoreNbr(Number(e.target.value)); }}
              className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/30"
            >
              {destStoresQuery.data && destStoresQuery.data.length > 0 ? (
                destStoresQuery.data.map(s => (
                  <option key={s.store_nbr} value={s.store_nbr}>{storeLabel(s)}</option>
                ))
              ) : (
                <option value={destStoreNbr}>Ubicación {destStoreNbr}</option>
              )}
            </select>
          )}

          {destBusinessId != null && (
            <button
              type="button"
              onClick={() => setCreating("store")}
              className="flex items-center gap-1 px-3 py-2 text-sm text-orange-600 hover:bg-orange-50 rounded-lg transition-colors"
            >
              <Plus className="w-4 h-4" /> Nueva ubicación
            </button>
          )}
        </div>
        {destBusinessId == null && (
          <p className="text-xs text-amber-700 font-medium">Elige un negocio destino antes de confirmar la carga.</p>
        )}
      </div>
  );

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div>
        <h2 className="text-2xl font-bold text-gray-800">Importar datos de ventas</h2>
        <p className="text-sm text-gray-500">Sube una foto, planilla Excel o PDF — Stocky extrae y ordena los datos automáticamente</p>
      </div>

      {/* Step 1: Upload */}
      {step === "upload" && (
        <div className="space-y-4">
          {destinationCard}

          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            className={`bg-white p-12 rounded-3xl border-2 border-dashed flex flex-col items-center justify-center text-center space-y-6 cursor-pointer transition-colors ${dragging ? "border-orange-400 bg-orange-50" : "border-gray-200 hover:border-orange-300"}`}
          >
            {previewMut.isPending ? (
              <BrandLoader
                size={64}
                className="py-2"
                label={`Stocky está leyendo ${fileName}...`}
                hint="Identificando fechas, productos, ventas, catálogo y stock. Un Excel grande puede tardar hasta un minuto."
              />
            ) : (
              <>
                <div className="w-20 h-20 bg-blue-50 rounded-2xl flex items-center justify-center">
                  <Upload className="w-10 h-10 text-blue-700" />
                </div>
                <div className="space-y-2">
                  <p className="text-xl font-bold text-gray-800">Sube tu archivo de ventas</p>
                  <p className="text-gray-400 text-sm max-w-sm">Arrastra o haz click para seleccionar. Stocky interpreta fotos de cuadernos, Excel desordenados o reportes PDF.</p>
                </div>
                <div className="flex space-x-4">
                  <div className="flex items-center space-x-1 text-[10px] font-bold text-gray-400 uppercase tracking-tighter">
                    <ImageIcon className="w-3 h-3" /> <span>JPG / PNG</span>
                  </div>
                  <div className="flex items-center space-x-1 text-[10px] font-bold text-gray-400 uppercase tracking-tighter">
                    <FileText className="w-3 h-3" /> <span>PDF / XLSX / CSV</span>
                  </div>
                </div>
              </>
            )}
          </div>

          <input ref={inputRef} type="file" accept={ACCEPTED} className="hidden" onChange={e => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />

          {previewError && (
            <div className="flex items-start gap-2 bg-red-50 text-red-700 text-sm px-4 py-3 rounded-xl">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{previewError.response?.data?.detail ?? "Error al procesar el archivo"}</span>
            </div>
          )}
        </div>
      )}

      {/* Step 2: Preview */}
      {step === "preview" && preview && (
        <div className="space-y-6">
          {destinationCard}

          {/* Summary bar */}
          <div className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-green-50 rounded-xl flex items-center justify-center shrink-0">
                <CheckCircle className="w-6 h-6 text-green-500" />
              </div>
              <div>
                <p className="font-bold text-gray-800">
                  {preview.records_found.toLocaleString("es-CL")} registros para {destBusinessName}
                </p>
                <p className="text-xs text-gray-500">
                  {destStoreLabel} · {preview.date_range_start ?? "sin fechas"} → {preview.date_range_end ?? ""} · {preview.families_detected.length} productos
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleReset} className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-500 hover:bg-gray-100 rounded-xl transition-colors">
                <X className="w-4 h-4" /> Cancelar
              </button>
              <button
                onClick={() => confirmMut.mutate()}
                disabled={
                  confirmMut.isPending ||
                  chatMut.isPending || // una corrección de año de Stocky todavía podría llegar
                  preview.records_found === 0 ||
                  preview.quality_issues.some(q => q.severity === "error") ||
                  (preview.records.length > 0 && salesUnit === null) ||
                  destBusinessId == null
                }
                title={
                  destBusinessId == null
                    ? "Elige un negocio destino antes de confirmar la carga."
                    : preview.records.length > 0 && salesUnit === null
                    ? "Debes indicar si los valores son pesos CLP o unidades antes de confirmar."
                    : preview.quality_issues.some(q => q.severity === "error")
                    ? "Hay errores de calidad bloqueantes. Resuélvelos antes de cargar."
                    : ""
                }
                className="flex items-center gap-2 px-5 py-2.5 bg-orange-600 text-white rounded-xl font-semibold hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
              >
                {confirmMut.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                Confirmar carga
              </button>
            </div>
          </div>

          {/* Warnings (de Claude durante extraccion) */}
          {preview.warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 space-y-1">
              {preview.warnings.map((w, i) => (
                <div key={i} className="flex items-start gap-2 text-sm text-amber-700">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Quality issues (del validador) */}
          {preview.quality_issues.length > 0 && (
            <div className="space-y-2">
              {preview.quality_issues.map((q, i) => {
                const styles = {
                  error:   { bg: "bg-red-50",    border: "border-red-200",    text: "text-red-700",    Icon: AlertCircle },
                  warning: { bg: "bg-amber-50",  border: "border-amber-200",  text: "text-amber-700",  Icon: AlertTriangle },
                  info:    { bg: "bg-blue-50",   border: "border-blue-200",   text: "text-blue-700",   Icon: Info },
                }[q.severity];
                const { Icon } = styles;
                return (
                  <div key={i} className={`${styles.bg} ${styles.border} border rounded-xl px-4 py-3 flex items-start gap-2`}>
                    <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${styles.text}`} />
                    <div className={`text-sm ${styles.text} space-y-0.5`}>
                      <div className="font-semibold uppercase tracking-tight text-[11px] opacity-70">
                        {q.code}{q.family ? ` · ${q.family}` : ""}
                      </div>
                      <div>{q.message}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {confirmError && (
            <div className="flex items-start gap-2 bg-red-50 text-red-700 text-sm px-4 py-3 rounded-xl">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{confirmError.response?.data?.detail ?? "Error al confirmar la carga"}</span>
            </div>
          )}

          {preview.data_type === "workbook" && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50 px-5 py-4">
              <p className="text-sm font-semibold text-blue-800">Libro con varias hojas detectado</p>
              <p className="text-xs text-blue-600 mt-1">
                Se cargará todo junto, en este orden: catálogo ({preview.product_records.length} productos),
                ventas ({preview.records.length.toLocaleString("es-CL")} filas) y stock ({preview.stock_records.length} productos).
              </p>
            </div>
          )}
          {preview.records.length > 0 && (
            hasBothCols ? (
              <div className="rounded-2xl border border-green-200 bg-green-50 px-5 py-4 flex items-center gap-3">
                <CheckCircle className="w-5 h-5 text-green-500 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-green-800">Unidades y monto CLP detectados automáticamente</p>
                  <p className="text-xs text-green-600 mt-0.5">Se guardarán ambas columnas: unidades vendidas y total en pesos.</p>
                </div>
              </div>
            ) : (
              <div className={`rounded-2xl border px-5 py-4 space-y-3 ${salesUnit === null ? "bg-amber-50 border-amber-300" : "bg-white border-gray-100"}`}>
                <p className="text-sm font-semibold text-gray-800">
                  ¿Qué representan los valores de ventas en este archivo?
                </p>
                {salesUnit === null && (
                  <p className="text-xs text-amber-700 font-medium">
                    Stocky detectó que los valores parecen ser montos en pesos. Confirma el tipo antes de cargar.
                  </p>
                )}
                <div className="flex gap-3">
                  <button
                    onClick={() => setSalesUnit("units")}
                    className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border-2 transition-all ${salesUnit === "units" ? "border-orange-500 bg-orange-50 text-orange-700" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"}`}
                  >
                    Unidades vendidas
                  </button>
                  <button
                    onClick={() => setSalesUnit("CLP")}
                    className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border-2 transition-all ${salesUnit === "CLP" ? "border-orange-500 bg-orange-50 text-orange-700" : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"}`}
                  >
                    Monto en pesos (CLP)
                  </button>
                </div>
              </div>
            )
          )}
          {preview.data_type === "products" && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50 px-5 py-4">
              <p className="text-sm font-semibold text-blue-800">Catálogo de parámetros detectado</p>
              <p className="text-xs text-blue-600 mt-1">Se actualizarán los costos y tiempos de entrega en la tabla de productos.</p>
            </div>
          )}
          {preview.data_type === "stock" && (
            <div className="rounded-2xl border border-green-200 bg-green-50 px-5 py-4">
              <p className="text-sm font-semibold text-green-800">Niveles de stock detectados</p>
              <p className="text-xs text-green-600 mt-1">Se actualizará el stock actual por familia en el módulo de inventario.</p>
            </div>
          )}

          {/* Stocky chat */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-50">
              <div className="w-7 h-7 rounded-full bg-orange-600 flex items-center justify-center shrink-0">
                <Blobatar name="stocky" size={20} animate="always" palette={STOCKY_PALETTE} />
              </div>
              <span className="text-sm font-semibold text-gray-800">Stocky</span>
              <span className="text-xs text-gray-400">· asistente de ingesta</span>
            </div>

            <div className="px-5 py-4 space-y-3 max-h-64 overflow-y-auto">
              {chatMessages.filter(m => m.role === "assistant").length === 0 && chatMut.isPending && (
                <div className="flex items-center gap-2 text-gray-400 text-sm">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Stocky está revisando los datos...</span>
                </div>
              )}
              {chatMessages.map((m, i) => (
                m.role === "assistant" ? (
                  <div key={i} className="flex items-start gap-2.5">
                    <div className="w-6 h-6 rounded-full bg-orange-600 flex items-center justify-center shrink-0 mt-0.5">
                      <Blobatar name="stocky" size={16} animate={false} palette={STOCKY_PALETTE} />
                    </div>
                    <div className="bg-gray-50 rounded-xl rounded-tl-none px-4 py-2.5 text-sm text-gray-700 max-w-xl leading-relaxed [&_strong]:font-semibold [&_strong]:text-gray-900 [&_ul]:mt-1 [&_ul]:space-y-0.5 [&_li]:ml-4 [&_li]:list-disc [&_p]:mb-1 last:[&_p]:mb-0">
                      <ReactMarkdown>{m.content}</ReactMarkdown>
                    </div>
                  </div>
                ) : i > 0 ? (
                  <div key={i} className="flex justify-end">
                    <div className="bg-orange-600 text-white rounded-xl rounded-tr-none px-4 py-2.5 text-sm max-w-sm leading-relaxed">
                      {m.content}
                    </div>
                  </div>
                ) : null
              ))}
              {chatMut.isPending && chatMessages.length > 0 && (
                <div className="flex items-center gap-2 text-gray-400 text-sm pl-8">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                </div>
              )}
              <div ref={chatBottomRef} />
            </div>

            <div className="px-4 py-3 border-t border-gray-50 flex gap-2">
              <input
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={e => e.key === "Enter" && sendChat()}
                placeholder="Pregúntale algo a Stocky..."
                className="flex-1 px-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/30"
              />
              <button
                onClick={sendChat}
                disabled={!chatInput.trim() || chatMut.isPending}
                className="px-3 py-2 bg-orange-600 text-white rounded-lg hover:opacity-90 disabled:opacity-40 transition-colors"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>

          {preview.product_records.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
              <p className="px-6 pt-4 text-sm font-semibold text-gray-700">Catálogo ({preview.product_records.length})</p>
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      {["Producto", "Familia", "Proveedor", "Costo unit.", "Costo pedido", "Lead time", "MOQ"].map(h => (
                        <th key={h} className="px-6 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {preview.product_records.map((p, i) => (
                      <tr key={i}>
                        <td className="px-6 py-2.5 font-medium text-gray-700">{p.family}</td>
                        <td className="px-6 py-2.5 text-gray-500">{p.category ?? "—"}</td>
                        <td className="px-6 py-2.5 text-gray-500">{p.supplier ?? "—"}</td>
                        <td className="px-6 py-2.5 text-gray-600">{p.unit_cost != null ? `$${p.unit_cost.toLocaleString("es-CL")}` : "—"}</td>
                        <td className="px-6 py-2.5 text-gray-600">{p.order_cost != null ? `$${p.order_cost.toLocaleString("es-CL")}` : "—"}</td>
                        <td className="px-6 py-2.5 text-gray-600">{p.lead_time_days != null ? `${p.lead_time_days}d` : "—"}</td>
                        <td className="px-6 py-2.5 text-gray-600">{p.moq ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {preview.stock_records.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
              <p className="px-6 pt-4 text-sm font-semibold text-gray-700">Stock ({preview.stock_records.length})</p>
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      {["Producto", "Stock disponible"].map(h => (
                        <th key={h} className="px-6 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {preview.stock_records.map((r, i) => (
                      <tr key={i}>
                        <td className="px-6 py-2.5 font-medium text-gray-700">{r.family}</td>
                        <td className="px-6 py-2.5 text-gray-600">{r.quantity.toLocaleString("es-CL")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Records table */}
          {preview.records.length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    {["Fecha", "Producto", "Familia", "Unidades", hasBothCols ? "Monto (CLP)" : "Promo"].map(h => (
                      <th key={h} className="px-6 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {preview.records.slice(0, 10).map((r, i) => (
                    <tr key={i} className="hover:bg-gray-50">
                      <td className="px-6 py-3 font-medium text-gray-700">{r.date}</td>
                      <td className="px-6 py-3 text-gray-600">{r.family}</td>
                      <td className="px-6 py-3 text-gray-400">{r.category ?? "—"}</td>
                      <td className="px-6 py-3 font-semibold text-gray-800">{r.sales.toLocaleString("es-CL")}</td>
                      <td className="px-6 py-3">
                        {hasBothCols ? (
                          r.revenue != null
                            ? <span className="font-medium text-gray-700">${r.revenue.toLocaleString("es-CL")}</span>
                            : <span className="text-[10px] text-gray-300">—</span>
                        ) : r.onpromotion ? (
                          <span className="text-[10px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded font-bold uppercase tracking-tighter">Sí</span>
                        ) : (
                          <span className="text-[10px] text-gray-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.records.length > 10 && (
              <p className="text-xs text-gray-400 mt-2 text-center">
                Mostrando 10 de {preview.records.length.toLocaleString("es-CL")} registros de ventas
              </p>
            )}
          </div>
          )}
        </div>
      )}

      {/* Step 3: Success */}
      {step === "success" && successData && (
        <div className="bg-white p-12 rounded-3xl shadow-sm border border-gray-100 text-center space-y-6">
          <div className="w-20 h-20 bg-green-500 rounded-full flex items-center justify-center mx-auto shadow-xl shadow-green-500/20">
            <CheckCircle className="w-10 h-10 text-white" />
          </div>
          <div className="space-y-2">
            <h3 className="text-2xl font-bold text-gray-800">¡Datos cargados!</h3>
            <p className="text-gray-500">
              <span className="font-semibold text-gray-700">{successData.loaded} registros</span> cargados en{" "}
              <span className="font-semibold text-gray-700">{destBusinessName}</span>
              {" · "}{destStoreLabel} · {successData.start} → {successData.end}
            </p>
            <p className="text-sm text-gray-400">{successData.families.join(", ")}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={goToDashboard}
              className="px-5 py-2.5 bg-orange-600 text-white rounded-xl font-semibold hover:opacity-90"
            >
              Ir al Inicio de {destBusinessName}
            </button>
            <button
              onClick={handleReset}
              className="px-5 py-2.5 text-gray-600 border border-gray-200 rounded-xl font-medium hover:bg-gray-50"
            >
              Cargar otro archivo
            </button>
          </div>
          <p className="flex items-center justify-center gap-2 text-xs text-gray-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Te llevamos al Inicio en unos segundos...
          </p>
        </div>
      )}

          <FormModal
            open={creating === "business"}
            title="Nuevo negocio"
            description="Quedarás como dueño. Se crea con una ubicación inicial (Tienda Principal)."
            fields={BUSINESS_FORM_FIELDS}
            submitLabel="Crear negocio"
            onSubmit={newBusinessMut.mutateAsync}
            onClose={() => setCreating(null)}
          />
          <FormModal
            open={creating === "store"}
            title="Nueva ubicación"
            description={`Se agrega a ${businessesQuery.data?.find(b => b.id === destBusinessId)?.name ?? "este negocio"} y queda seleccionada como destino de la carga.`}
            fields={STORE_FORM_FIELDS}
            submitLabel="Crear ubicación"
            onSubmit={newStoreMut.mutateAsync}
            onClose={() => setCreating(null)}
          />
    </div>
  );
}
