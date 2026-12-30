import { useState, useEffect, useCallback } from "react";
import { supabase } from "../../supabaseClient";
import AdminStaffTable from "./AdminStaffTable";
import AdminAddStaffForm from "./AdminAddStaffForm";
import AdminEditStaffForm from "./AdminEditStaffForm";
import Button from "../../components/ui/Button";
import Card from "../../components/ui/Card";
import Badge from "../../components/ui/Badge";
import {
  ClipboardDocumentListIcon,
  UserPlusIcon,
  MapPinIcon,
  ArrowRightIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  XMarkIcon,
  BellAlertIcon,
  PaperAirplaneIcon,
  ArrowPathIcon,
} from "@heroicons/react/24/outline";

async function extractFunctionError(error, fallbackMessage) {
  let message = error?.message || fallbackMessage;
  let partialDelete = false;
  try {
    if (error?.context && typeof error.context.json === "function") {
      const payload = await error.context.json();
      if (typeof payload?.error === "string" && payload.error) {
        message = payload.error;
      } else if (payload?.error?.message) {
        message = payload.error.message;
      }
      partialDelete = Boolean(payload?.partial_delete);
    }
  } catch {
    // Keep fallback message if response body is not JSON
  }
  return { message, partialDelete };
}

const AdminDashboard = ({ schoolId, userRole, onNavigate }) => {
  const [activeTab, setActiveTab] = useState("manage");
  const [staffList, setStaffList] = useState([]);
  const [schoolName, setSchoolName] = useState("");
  const [editingStaff, setEditingStaff] = useState(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleteSuccess, setDeleteSuccess] = useState("");
  const [pendingAlerts, setPendingAlerts] = useState([]);
  const [alertNotes, setAlertNotes] = useState({});
  const [processingAlertId, setProcessingAlertId] = useState(null);
  const [alertError, setAlertError] = useState("");
  const [alertFeedback, setAlertFeedback] = useState("");

  const canVerifyAlerts =
    !userRole || ["headmaster", "superadmin"].includes(String(userRole).toLowerCase());

  const fetchSchoolName = useCallback(async () => {
    if (!schoolId) return;
    const { data, error } = await supabase
      .from("schools")
      .select("school_name")
      .eq("school_id", schoolId)
      .single();
    if (!error && data) setSchoolName(data.school_name);
  }, [schoolId]);

  const fetchStaffList = useCallback(async () => {
    if (!schoolId) return;
    const { data, error } = await supabase
      .from("staff")
      .select("*")
      .eq("school_id", schoolId)
      .order("full_name", { ascending: true });
    if (!error && data) setStaffList(data);
  }, [schoolId]);

  const fetchPendingAlerts = useCallback(async () => {
    if (!schoolId || !canVerifyAlerts) return;
    const { data, error } = await supabase
      .from("flood_alerts")
      .select(
        "id, school_id, status, tier, station_id, station_name, water_level_m, threshold_m, message, created_at"
      )
      .eq("school_id", schoolId)
      .eq("status", "pending_verification")
      .order("created_at", { ascending: false });
    if (!error && data) setPendingAlerts(data);
  }, [schoolId, canVerifyAlerts]);

  useEffect(() => {
    if (schoolId) fetchSchoolName();
    if (activeTab === "manage") fetchStaffList();
  }, [schoolId, activeTab, fetchSchoolName, fetchStaffList]);

  useEffect(() => {
    if (!schoolId || !canVerifyAlerts) return;
    fetchPendingAlerts();

    const channel = supabase
      .channel(`flood-alerts-${schoolId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "flood_alerts",
          filter: `school_id=eq.${schoolId}`,
        },
        () => {
          fetchPendingAlerts();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [schoolId, canVerifyAlerts, fetchPendingAlerts]);

  useEffect(() => {
    if (!deleteSuccess) return;
    const timer = window.setTimeout(() => setDeleteSuccess(""), 4000);
    return () => window.clearTimeout(timer);
  }, [deleteSuccess]);

  useEffect(() => {
    if (!alertFeedback) return;
    const timer = window.setTimeout(() => setAlertFeedback(""), 6000);
    return () => window.clearTimeout(timer);
  }, [alertFeedback]);

  const handleDispatchAlert = async (alert, action) => {
    if (processingAlertId) return;
    const trimmedNote = (alertNotes[alert.id] || "").trim();

    setProcessingAlertId(alert.id);
    setAlertError("");
    setAlertFeedback("");

    try {
      const body = {
        alert_id: alert.id,
        action,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };

      const { data, error } = await supabase.functions.invoke(
        "dispatch-flood-alert",
        { body }
      );

      if (error || !data?.ok) {
        const { message } = await extractFunctionError(
          error,
          data?.error || "Failed to process flood alert."
        );
        setAlertError(message);
        await fetchPendingAlerts();
        return;
      }

      setAlertNotes((prev) => {
        const next = { ...prev };
        delete next[alert.id];
        return next;
      });

      if (action === "broadcast") {
        setAlertFeedback(
          `Broadcast sent for ${alert.station_name}: ${data.sent_count ?? 0} sent, ${data.failed_count ?? 0} failed.`
        );
      } else {
        setAlertFeedback(
          `Dismissed ${String(alert.tier || "").toUpperCase()} alert for ${alert.station_name}.`
        );
      }

      await fetchPendingAlerts();
    } catch (err) {
      setAlertError(err?.message || "Failed to process flood alert.");
    } finally {
      setProcessingAlertId(null);
    }
  };

  const handleDeleteStaff = async (staffId, staffName) => {
    const confirmDelete = window.confirm(
      `Are you sure you want to permanently delete ${staffName}'s access profile and login account?`
    );
    if (!confirmDelete) return;

    setDeleteError("");
    setDeleteSuccess("");

    const { data, error } = await supabase.functions.invoke("delete-staff-user", {
      body: { staff_id: staffId },
    });

    if (error || !data?.ok) {
      const { message, partialDelete } = await extractFunctionError(
        error,
        data?.error || "Failed to delete staff account."
      );
      setDeleteError(
        partialDelete
          ? `${message} (The staff profile row was removed, but the login account still exists.)`
          : message
      );
      if (partialDelete) {
        await fetchStaffList();
      }
      return;
    }

    setDeleteSuccess(`Permanently deleted ${staffName}'s staff profile and login account.`);
    await fetchStaffList();
  };

  const triggerEditMode = (staff) => {
    setEditingStaff(staff);
    setActiveTab("edit");
  };

  return (
    <div className="fade-in space-y-6 relative">
      {/* HEADER BANNER */}
      <Card className="p-4 md:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-slate-800">
              School Management
            </h1>
            <p className="text-slate-500 text-sm mt-1">
              {schoolName || "Loading school details..."}
            </p>
          </div>
          
          {onNavigate && (
            <div className="flex items-center gap-3">
              <Button
                onClick={() => onNavigate("locations")}
                variant="secondary"
                className="px-4 py-2.5 text-sm"
              >
                <MapPinIcon className="w-5 h-5" />
                Location Manager
                <ArrowRightIcon className="w-4 h-4 ml-1" />
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* PENDING FLOOD ALERTS VERIFICATION */}
      {canVerifyAlerts && (pendingAlerts.length > 0 || alertError || alertFeedback) && (
        <div className="space-y-3">
          {alertError && (
            <div className="flex items-start justify-between gap-3 p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm font-semibold">
              <div className="flex items-start gap-2.5">
                <ExclamationTriangleIcon className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                <span>{alertError}</span>
              </div>
              <button
                type="button"
                onClick={() => setAlertError("")}
                aria-label="Dismiss flood alert error"
                className="text-red-400 hover:text-red-600 cursor-pointer shrink-0"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>
          )}

          {alertFeedback && (
            <div className="flex items-center justify-between gap-3 p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-sm font-semibold">
              <div className="flex items-center gap-2.5">
                <CheckCircleIcon className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>{alertFeedback}</span>
              </div>
              <button
                type="button"
                onClick={() => setAlertFeedback("")}
                aria-label="Dismiss flood alert message"
                className="text-emerald-500 hover:text-emerald-700 cursor-pointer shrink-0"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>
          )}

          {pendingAlerts.length > 0 && (
            <Card className="border-amber-200 overflow-hidden">
              <div className="h-1 bg-gradient-to-r from-amber-500 via-orange-500 to-red-500" />
              <div className="p-4 md:p-5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <BellAlertIcon className="w-5 h-5 text-red-600 shrink-0" />
                    <h2 className="text-sm sm:text-base font-bold text-slate-800">
                      Pending Flood Alerts ({pendingAlerts.length})
                    </h2>
                  </div>
                  <span className="text-xs font-medium text-slate-500">
                    Headmaster verification required before Telegram broadcast
                  </span>
                </div>

                <div className="divide-y divide-slate-100">
                  {pendingAlerts.map((alert) => {
                    const isBusy = processingAlertId === alert.id;
                    const tierVariant =
                      alert.tier === "danger"
                        ? "danger"
                        : alert.tier === "warning"
                        ? "warning"
                        : "alert";

                    return (
                      <div
                        key={alert.id}
                        className="py-3 first:pt-1 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={tierVariant}>{alert.tier}</Badge>
                            <span className="font-bold text-slate-800 text-sm">
                              {alert.station_name}
                            </span>
                            <span className="font-mono text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                              {Number(alert.water_level_m).toFixed(2)}m / threshold{" "}
                              {Number(alert.threshold_m).toFixed(2)}m
                            </span>
                            {alert.created_at && (
                              <span className="text-xs text-slate-400">
                                {new Date(alert.created_at).toLocaleString()}
                              </span>
                            )}
                          </div>
                          {alert.message && (
                            <p className="text-xs text-slate-600 leading-snug">
                              {alert.message}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                          <input
                            type="text"
                            value={alertNotes[alert.id] || ""}
                            onChange={(e) =>
                              setAlertNotes((prev) => ({
                                ...prev,
                                [alert.id]: e.target.value,
                              }))
                            }
                            placeholder="Optional note for teachers..."
                            disabled={isBusy}
                            className="sm:w-52 px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600 outline-none disabled:opacity-60"
                          />
                          <Button
                            type="button"
                            variant="primary"
                            disabled={isBusy}
                            onClick={() => handleDispatchAlert(alert, "broadcast")}
                            className="px-3.5 py-2 text-xs sm:text-sm whitespace-nowrap"
                          >
                            {isBusy ? (
                              <ArrowPathIcon className="w-4 h-4 animate-spin" />
                            ) : (
                              <PaperAirplaneIcon className="w-4 h-4 -rotate-45" />
                            )}
                            Confirm &amp; Broadcast
                          </Button>
                          <Button
                            type="button"
                            variant="cancel"
                            disabled={isBusy}
                            onClick={() => handleDispatchAlert(alert, "dismiss")}
                            className="px-3.5 py-2 text-xs sm:text-sm whitespace-nowrap"
                          >
                            Dismiss
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* TAB NAVIGATION */}
      <div className="flex gap-8 border-b border-slate-200">
        <button
          onClick={() => setActiveTab("manage")}
          className={`flex items-center gap-2 pb-4 font-bold text-lg transition-all ${
            activeTab === "manage" 
              ? "text-teal-600 border-b-4 border-teal-600" 
              : "text-slate-400 hover:text-slate-600 border-b-4 border-transparent"
          }`}
        >
          <ClipboardDocumentListIcon className="w-6 h-6" />
          Master Staff List
        </button>
        <button
          onClick={() => setActiveTab("register")}
          className={`flex items-center gap-2 pb-4 font-bold text-lg transition-all ${
            activeTab === "register" 
              ? "text-teal-600 border-b-4 border-teal-600" 
              : "text-slate-400 hover:text-slate-600 border-b-4 border-transparent"
          }`}
        >
          <UserPlusIcon className="w-6 h-6" />
          Register New Staff
        </button>
      </div>

      {/* STATUS BANNERS */}
      {deleteError && (
        <div className="flex items-start justify-between gap-3 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm font-semibold">
          <div className="flex items-start gap-2.5">
            <ExclamationTriangleIcon className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
            <span>{deleteError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteError("")}
            aria-label="Dismiss error"
            className="text-red-400 hover:text-red-600 cursor-pointer shrink-0"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
      )}

      {deleteSuccess && (
        <div className="flex items-center justify-between gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-sm font-semibold">
          <div className="flex items-center gap-2.5">
            <CheckCircleIcon className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{deleteSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteSuccess("")}
            aria-label="Dismiss message"
            className="text-emerald-500 hover:text-emerald-700 cursor-pointer shrink-0"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* COMPONENTS RENDERING */}
      <div className="pt-2">
        {activeTab === "manage" && (
          <AdminStaffTable 
            staffList={staffList} 
            onEdit={triggerEditMode} 
            onDelete={handleDeleteStaff} 
          />
        )}

        {activeTab === "register" && (
          <AdminAddStaffForm 
            schoolId={schoolId} 
            onSuccess={() => setActiveTab("manage")} 
          />
        )}

        {activeTab === "edit" && editingStaff && (
          <AdminEditStaffForm 
            staff={editingStaff} 
            onSuccess={() => setActiveTab("manage")} 
            onCancel={() => setActiveTab("manage")} 
          />
        )}
      </div>
    </div>
  );
};

export default AdminDashboard;