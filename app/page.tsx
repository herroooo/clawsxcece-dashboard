"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";

interface CalendlyBooking {
  id: string;
  clientName: string;
  instagramHandle: string;
  servicePreference: string;
  appointmentTime: string;
  price: string;
  inspoPhotoUrls: string[];
}

const GOOGLE_SHEET_CSV_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vR6vmPLxraM66uC_0Fv1mruHiCQ2j8Vq0YlTAviS--6L_fLjuCRpq--XZYxNppQpxta1qI_0RJ1A8TA/pub?output=csv";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Parses CSV text safely even when cells contain newlines or commas inside quotes
function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentVal = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        currentVal += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      currentRow.push(currentVal.trim());
      currentVal = "";
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      if (char === "\r" && nextChar === "\n") i++;
      currentRow.push(currentVal.trim());
      if (currentRow.some((cell) => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentVal = "";
    } else {
      currentVal += char;
    }
  }

  if (currentVal !== "" || currentRow.length > 0) {
    currentRow.push(currentVal.trim());
    if (currentRow.some((cell) => cell !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}

// Converts "3:00 PM - Saturday, 14 November 2026" into a Date object
function parseAppointmentDate(dateTimeStr: string): Date | null {
  const match = dateTimeStr.match(
    /^(\d{1,2}):(\d{2})\s*(AM|PM)\s*-\s*[A-Za-z]+,\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i
  );

  if (match) {
    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const meridiem = match[3].toUpperCase();
    const day = parseInt(match[4], 10);
    const monthName = match[5].toLowerCase();
    const year = parseInt(match[6], 10);

    const monthIndex = MONTH_NAMES.findIndex(
      (m) => m.toLowerCase() === monthName
    );

    if (monthIndex !== -1) {
      if (meridiem === "PM" && hours !== 12) hours += 12;
      if (meridiem === "AM" && hours === 12) hours = 0;

      const dateObj = new Date(year, monthIndex, day, hours, minutes, 0);
      if (!isNaN(dateObj.getTime())) return dateObj;
    }
  }

  const parsedTimestamp = Date.parse(dateTimeStr);
  if (!isNaN(parsedTimestamp)) {
    return new Date(parsedTimestamp);
  }

  return null;
}

// Converts "3:00 PM - Saturday, 14 November 2026" into a sortable timestamp
function parseAppointmentTimestamp(dateTimeStr: string): number {
  const dateObj = parseAppointmentDate(dateTimeStr);
  return dateObj ? dateObj.getTime() : Number.MAX_SAFE_INTEGER;
}

// Returns a folder key like "2026-11" and label like "November 2026"
function getMonthFolderInfo(dateTimeStr: string): {
  key: string;
  label: string;
  sortValue: number;
} | null {
  const dateObj = parseAppointmentDate(dateTimeStr);
  if (!dateObj) return null;

  const year = dateObj.getFullYear();
  const monthIdx = dateObj.getMonth();
  const key = `${year}-${String(monthIdx + 1).padStart(2, "0")}`;
  const label = `${MONTH_NAMES[monthIdx]} ${year}`;
  const sortValue = year * 100 + monthIdx;

  return { key, label, sortValue };
}

// Resizes & compresses uploaded image into a persistent base64 data URL so it survives refreshes
function compressImageToDataURL(
  file: File,
  maxWidth = 600,
  quality = 0.75
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(event.target?.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = event.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function Dashboard() {
  const [bookings, setBookings] = useState<CalendlyBooking[]>([]);
  const [syncingBookings, setSyncingBookings] = useState(true);
  const [confirmedIds, setConfirmedIds] = useState<Record<string, boolean>>({});
  const [selectedBooking, setSelectedBooking] =
    useState<CalendlyBooking | null>(null);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [selectedArchiveFolder, setSelectedArchiveFolder] = useState<
    string | null
  >(null);

  const fetchBookings = useCallback(async () => {
    setSyncingBookings(true);
    try {
      const response = await fetch(`${GOOGLE_SHEET_CSV_URL}&t=${Date.now()}`, {
        cache: "no-store",
      });
      const csvText = await response.text();
      const rows = parseCSV(csvText);

      // Load saved local prices, confirmation statuses, & inspo photos
      let savedPrices: Record<string, string> = {};
      let savedConfirmations: Record<string, boolean> = {};
      let savedPhotos: Record<string, string[]> = {};
      try {
        const storedPrices = localStorage.getItem("clawsxcece_prices");
        if (storedPrices) savedPrices = JSON.parse(storedPrices);

        const storedConfirmations = localStorage.getItem(
          "clawsxcece_confirmed"
        );
        if (storedConfirmations)
          savedConfirmations = JSON.parse(storedConfirmations);

        const storedPhotos = localStorage.getItem("clawsxcece_photos");
        if (storedPhotos) savedPhotos = JSON.parse(storedPhotos);
      } catch {
        // Ignore storage errors
      }
      setConfirmedIds(savedConfirmations);

      // Skip header row (index 0), map columns A-G, and sort chronologically (earliest first)
      const parsedBookings: CalendlyBooking[] = rows
        .slice(1)
        .filter((row) => row[1] || row[2])
        .map((row) => {
          const clientName = row[1] || "Client";
          const appointmentTime = row[4] || "TBD";
          const bookingId =
            row[0]?.trim() ||
            `${clientName.toLowerCase().trim()}_${appointmentTime
              .toLowerCase()
              .trim()}`;
          const sheetPrice = row[5] || "";
          const sheetPhotos = row[6]
            ? row[6]
                .split(",")
                .map((u) => u.trim())
                .filter(Boolean)
            : [];
          const localPhotos = savedPhotos[bookingId] || [];

          return {
            id: bookingId,
            clientName,
            instagramHandle: row[2] || "",
            servicePreference: (row[3] || "Nail Appointment").replace(
              /\n+/g,
              " • "
            ),
            appointmentTime,
            price:
              savedPrices[bookingId] !== undefined
                ? savedPrices[bookingId]
                : sheetPrice,
            inspoPhotoUrls: [...sheetPhotos, ...localPhotos],
          };
        })
        .sort(
          (a, b) =>
            parseAppointmentTimestamp(a.appointmentTime) -
            parseAppointmentTimestamp(b.appointmentTime)
        );

      setBookings(parsedBookings);
    } catch (error) {
      console.error("Failed to fetch Google Sheet bookings:", error);
    } finally {
      setSyncingBookings(false);
    }
  }, []);

  useEffect(() => {
    fetchBookings();
  }, [fetchBookings]);

  // Determine current month folder key (e.g. "2026-12")
  const nowDate = new Date();
  const currentMonthKey = `${nowDate.getFullYear()}-${String(
    nowDate.getMonth() + 1
  ).padStart(2, "0")}`;

  // Split bookings into active/upcoming (current or future month) vs past months
  const { activeBookings, pastMonthFolders } = useMemo(() => {
    const active: CalendlyBooking[] = [];
    const folderMap = new Map<
      string,
      { key: string; label: string; sortValue: number; items: CalendlyBooking[] }
    >();

    bookings.forEach((booking) => {
      const info = getMonthFolderInfo(booking.appointmentTime);
      if (!info || info.key >= currentMonthKey) {
        active.push(booking);
      } else {
        const existing = folderMap.get(info.key);
        if (existing) {
          existing.items.push(booking);
        } else {
          folderMap.set(info.key, {
            key: info.key,
            label: info.label,
            sortValue: info.sortValue,
            items: [booking],
          });
        }
      }
    });

    // Most recent past month first (e.g., November 2026 before October 2026)
    const folders = Array.from(folderMap.values()).sort(
      (a, b) => b.sortValue - a.sortValue
    );

    return { activeBookings: active, pastMonthFolders: folders };
  }, [bookings, currentMonthKey]);

  // Default to the most recent past month folder when folders exist
  useEffect(() => {
    if (pastMonthFolders.length === 0) {
      setSelectedArchiveFolder(null);
    } else if (
      !selectedArchiveFolder ||
      !pastMonthFolders.some((f) => f.key === selectedArchiveFolder)
    ) {
      setSelectedArchiveFolder(pastMonthFolders[0].key);
    }
  }, [pastMonthFolders, selectedArchiveFolder]);

  const activeFolder = useMemo(
    () =>
      pastMonthFolders.find((f) => f.key === selectedArchiveFolder) || null,
    [pastMonthFolders, selectedArchiveFolder]
  );

  // Filter queue: show only if appointment is within the next 7 days, and hasn't passed yet
  const now = Date.now();
  const sevenDaysFromNow = now + 7 * 24 * 60 * 60 * 1000;

  const queueBookings = activeBookings.filter((booking) => {
    const apptTime = parseAppointmentTimestamp(booking.appointmentTime);
    if (isNaN(apptTime)) return true;
    return apptTime >= now && apptTime <= sevenDaysFromNow;
  });

  const handleDraftConfirmation = (booking: CalendlyBooking) => {
    setSelectedBooking(booking);
    setCopied(false);
    setDraft(
      `haiii! I just wanted to confirm your appointment for ${booking.appointmentTime}! my addy is 33 charles st east !`
    );
  };

  const handleCopyDraft = async () => {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy text:", err);
    }
  };

  const markAsConfirmed = (id: string) => {
    setConfirmedIds((prev) => {
      const updated = { ...prev, [id]: true };
      try {
        localStorage.setItem("clawsxcece_confirmed", JSON.stringify(updated));
      } catch {
        // Ignore storage errors
      }
      return updated;
    });
  };

  // Update price for a specific booking and save persistently to localStorage
  const handlePriceChange = (id: string, newPrice: string) => {
    setBookings((prev) => {
      const updated = prev.map((b) =>
        b.id === id ? { ...b, price: newPrice } : b
      );
      try {
        const existingRaw = localStorage.getItem("clawsxcece_prices");
        const priceMap: Record<string, string> = existingRaw
          ? JSON.parse(existingRaw)
          : {};
        if (newPrice === "") {
          delete priceMap[id];
        } else {
          priceMap[id] = newPrice;
        }
        localStorage.setItem("clawsxcece_prices", JSON.stringify(priceMap));
      } catch {
        // Ignore storage errors
      }
      return updated;
    });
  };

  // Helper to persist all local data-URL photos to localStorage
  const persistPhotos = (updatedBookings: CalendlyBooking[]) => {
    try {
      const existingRaw = localStorage.getItem("clawsxcece_photos");
      const photoMap: Record<string, string[]> = existingRaw
        ? JSON.parse(existingRaw)
        : {};
      updatedBookings.forEach((b) => {
        const localOnly = b.inspoPhotoUrls.filter((url) =>
          url.startsWith("data:")
        );
        if (localOnly.length > 0) {
          photoMap[b.id] = localOnly;
        } else {
          delete photoMap[b.id];
        }
      });
      localStorage.setItem("clawsxcece_photos", JSON.stringify(photoMap));
    } catch (err) {
      console.error("Storage full or unavailable:", err);
      alert(
        "Browser storage is full! Try removing older photos from past appointments first."
      );
    }
  };

  // Handle attaching multiple inspiration photos and saving persistently
  const handlePhotoUpload = async (
    id: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      try {
        const compressedUrls = await Promise.all(
          Array.from(files).map((file) => compressImageToDataURL(file))
        );

        setBookings((prev) => {
          const updated = prev.map((b) =>
            b.id === id
              ? {
                  ...b,
                  inspoPhotoUrls: [...b.inspoPhotoUrls, ...compressedUrls],
                }
              : b
          );
          persistPhotos(updated);
          return updated;
        });
      } catch (err) {
        console.error("Failed to process uploaded images:", err);
      }
      e.target.value = "";
    }
  };

  // Remove a specific inspiration photo by index and update localStorage
  const handleRemovePhoto = (id: string, photoIndex: number) => {
    setBookings((prev) => {
      const updated = prev.map((b) =>
        b.id === id
          ? {
              ...b,
              inspoPhotoUrls: b.inspoPhotoUrls.filter(
                (_, idx) => idx !== photoIndex
              ),
            }
          : b
      );
      persistPhotos(updated);
      return updated;
    });
  };

  // Summed total of profits for active/upcoming appointments
  const totalProfits = activeBookings.reduce((sum, booking) => {
    const num = parseFloat(booking.price);
    return sum + (isNaN(num) ? 0 : num);
  }, 0);

  // Summed total of profits for currently selected past month folder
  const archiveFolderTotal = activeFolder
    ? activeFolder.items.reduce((sum, booking) => {
        const num = parseFloat(booking.price);
        return sum + (isNaN(num) ? 0 : num);
      }, 0)
    : 0;

  // Format handle cleanly with @ for display and without @ for IG URL
  const formatDisplayHandle = (handle: string) => {
    if (!handle) return "No IG Handle";
    return handle.startsWith("@") ? handle : `@${handle}`;
  };

  const getCleanInstagramUsername = (handle: string) => {
    return handle.replace(/^@+/, "").trim();
  };

  const renderBookingCard = (booking: CalendlyBooking) => (
    <div key={booking.id} className="relative pl-6">
      {/* Timeline Dot */}
      <span className="absolute -left-[9px] top-4 w-4 h-4 rounded-full bg-[#FFB5E7] border-2 border-white shadow-sm" />

      <div className="p-4 bg-white border border-slate-200/80 rounded-xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Left: Time, Client & Preference */}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#FFB5E7]/40 text-slate-900">
              {booking.appointmentTime}
            </span>
            <span className="font-bold text-slate-900">
              {booking.clientName}
            </span>
            {booking.instagramHandle && (
              <span className="text-xs font-medium text-slate-500">
                ({formatDisplayHandle(booking.instagramHandle)})
              </span>
            )}
          </div>
          <p className="text-sm text-slate-700 pt-1">
            <span className="font-semibold text-slate-900">
              Service Preference:{" "}
            </span>
            {booking.servicePreference}
          </p>
        </div>

        {/* Right: Inspo Photo Dropdown & Price Box */}
        <div className="flex flex-wrap items-center gap-4 shrink-0">
          {/* Dropdown for Attaching/Viewing Multiple Inspo Photos */}
          <details className="relative">
            <summary className="cursor-pointer list-none px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5">
              <span>
                {booking.inspoPhotoUrls.length > 0
                  ? `🖼️ ${booking.inspoPhotoUrls.length} Inspo ${
                      booking.inspoPhotoUrls.length === 1 ? "Photo" : "Photos"
                    } ▾`
                  : "📎 Attach Inspo ▾"}
              </span>
            </summary>

            <div className="absolute right-0 mt-2 w-72 p-3 bg-white border border-slate-200 rounded-xl shadow-lg z-10 space-y-2.5">
              <label className="block text-xs font-semibold text-slate-700">
                Upload Client Inspo Photos:
              </label>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handlePhotoUpload(booking.id, e)}
                className="block w-full text-xs text-slate-600 file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[#FFB5E7] file:text-slate-900 hover:file:bg-[#ffa2e1] cursor-pointer"
              />
              {booking.inspoPhotoUrls.length > 0 && (
                <div className="grid grid-cols-2 gap-2 pt-1 max-h-64 overflow-y-auto">
                  {booking.inspoPhotoUrls.map((url, idx) => (
                    <div key={idx} className="relative group">
                      <img
                        src={url}
                        alt={`Client nail inspiration ${idx + 1}`}
                        className="w-full h-28 object-cover rounded-lg border border-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemovePhoto(booking.id, idx)}
                        title="Remove photo"
                        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/75 text-white text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>

          {/* Price Input Box */}
          <div className="flex items-center gap-1.5">
            <label className="text-xs font-semibold text-slate-700">
              Price ($):
            </label>
            <input
              type="number"
              placeholder="0.00"
              value={booking.price}
              onChange={(e) => handlePriceChange(booking.id, e.target.value)}
              className="w-24 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#FFB5E7]"
            />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <main className="min-h-screen bg-[#B0FEE8] text-slate-900 p-4 sm:p-8">
      <header className="mb-8 border-b border-slate-900/10 pb-4 flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold">@clawsxcece Lead Engine</h1>
          <p className="text-sm text-slate-700">
            Compliant Inbound Capture & Appointment Confirmation Pipeline
          </p>
        </div>

        {/* Top Right Logo Container */}
        <div className="flex items-center gap-3">
          <img
            src="/logo.png"
            alt="ClawsxCece Logo"
            className="w-14 h-14 object-contain rounded-full shadow-sm"
          />
        </div>
      </header>

      {/* --- BOOKING CONFIRMATIONS & OUTREACH CONSOLE --- */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mb-8">
        <section className="lg:col-span-2 bg-white/80 backdrop-blur-sm border border-slate-900/10 rounded-xl p-5 shadow-sm overflow-hidden">
          <div className="mb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Client Confirmation Queue
            </h2>
            <p className="text-xs text-slate-600">
              Showing current & upcoming clients with appointments within the next 7 days
            </p>
          </div>

          {syncingBookings && bookings.length === 0 ? (
            <p className="text-sm text-slate-600 py-6 text-center animate-pulse">
              Loading clients from Google Sheet...
            </p>
          ) : queueBookings.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              No upcoming appointments within the 7-day confirmation window.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[500px]">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 text-sm">
                    <th className="pb-2 pr-4">User</th>
                    <th className="pb-2 pr-4">Appointment Date & Time</th>
                    <th className="pb-2 pr-4">Status</th>
                    <th className="pb-2">Actions</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {queueBookings.map((booking) => {
                    const isConfirmed = !!confirmedIds[booking.id];
                    return (
                      <tr key={booking.id}>
                        <td className="py-3 pr-4 font-medium">
                          <div>{formatDisplayHandle(booking.instagramHandle)}</div>
                          <div className="text-xs text-slate-500">
                            {booking.clientName}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-sm text-slate-700 whitespace-nowrap">
                          {booking.appointmentTime}
                        </td>
                        <td className="py-3 pr-4 whitespace-nowrap">
                          <span
                            className={`text-xs px-2.5 py-1 rounded-full font-semibold ${
                              isConfirmed
                                ? "bg-emerald-200/70 text-emerald-950"
                                : "bg-[#FFB5E7]/40 text-slate-900"
                            }`}
                          >
                            {isConfirmed ? "Confirmed" : "Unconfirmed"}
                          </span>
                        </td>
                        <td className="py-3 whitespace-nowrap">
                          <button
                            onClick={() => handleDraftConfirmation(booking)}
                            className="px-3 py-1.5 bg-[#FFB5E7] hover:bg-[#ffa2e1] text-slate-900 font-semibold text-xs rounded-lg transition-colors shadow-sm"
                          >
                            Draft DM
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="bg-white/80 backdrop-blur-sm border border-slate-900/10 rounded-xl p-5 shadow-sm flex flex-col justify-between">
          <div>
            <h2 className="text-lg font-semibold mb-4 text-slate-900">
              Outreach Console
            </h2>

            {selectedBooking ? (
              <>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 mb-3">
                  <p className="font-bold text-slate-900">
                    {formatDisplayHandle(selectedBooking.instagramHandle)}{" "}
                    <span className="font-normal text-xs text-slate-500">
                      ({selectedBooking.clientName})
                    </span>
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {selectedBooking.appointmentTime}
                  </p>
                </div>

                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={5}
                  className="w-full bg-white border border-slate-300 rounded-lg p-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#FFB5E7]"
                />

                <div className="mt-3 space-y-2">
                  <button
                    type="button"
                    onClick={handleCopyDraft}
                    className="w-full bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg p-2.5 text-sm transition-colors shadow-sm"
                  >
                    {copied ? "✓ Copied DM!" : "Copy DM"}
                  </button>

                  {getCleanInstagramUsername(
                    selectedBooking.instagramHandle
                  ) && (
                    <a
                      href={`https://www.instagram.com/${getCleanInstagramUsername(
                        selectedBooking.instagramHandle
                      )}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => markAsConfirmed(selectedBooking.id)}
                      className="block text-center bg-[#FFB5E7] hover:bg-[#ffa2e1] text-slate-900 font-bold rounded-lg p-2.5 text-sm transition-colors shadow-sm"
                    >
                      Open IG & Send DM
                    </a>
                  )}
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-500 py-8 text-center">
                Select a client to draft their confirmation DM.
              </p>
            )}
          </div>
        </section>
      </div>

      {/* --- CALENDLY APPOINTMENTS TIMELINE & PROFIT TRACKER --- */}
      <section className="bg-white/80 backdrop-blur-sm border border-slate-900/10 rounded-xl p-6 shadow-sm mb-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Current & Upcoming Appointments
            </h2>
            <p className="text-xs text-slate-600">
              Active schedule for this month & upcoming months with inspo photos & pricing
            </p>
          </div>

          <button
            onClick={fetchBookings}
            disabled={syncingBookings}
            className="px-3 py-1.5 bg-[#FFB5E7] hover:bg-[#ffa2e1] disabled:opacity-50 text-slate-900 font-semibold text-xs rounded-lg transition-colors shadow-sm"
          >
            {syncingBookings ? "Syncing..." : "↻ Refresh Sheet"}
          </button>
        </div>

        {/* Timeline Boxes */}
        {syncingBookings && bookings.length === 0 ? (
          <p className="text-sm text-slate-600 py-6 text-center animate-pulse">
            Loading synced Calendly bookings...
          </p>
        ) : activeBookings.length === 0 ? (
          <p className="text-sm text-slate-500 py-6 text-center">
            No appointments scheduled for the current or upcoming months yet.
          </p>
        ) : (
          <div className="relative border-l-2 border-[#FFB5E7] ml-3 space-y-6 pb-2">
            {activeBookings.map(renderBookingCard)}
          </div>
        )}

        {/* Bottom Summed Total of Profits */}
        <div className="mt-6 pt-4 border-t border-slate-200 flex justify-between items-center">
          <span className="text-sm font-semibold text-slate-700">
            Total Estimated Profits ({activeBookings.length} Active Appointments)
          </span>
          <div className="px-4 py-2 bg-[#FFB5E7] rounded-xl shadow-sm">
            <span className="text-lg font-extrabold text-slate-900">
              ${totalProfits.toFixed(2)}
            </span>
          </div>
        </div>
      </section>

      {/* --- PAST APPOINTMENTS ARCHIVE BY MONTH --- */}
      {pastMonthFolders.length > 0 && (
        <section className="bg-white/80 backdrop-blur-sm border border-slate-900/10 rounded-xl p-6 shadow-sm">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Past Appointments Archive
              </h2>
              <p className="text-xs text-slate-600">
                Select a past month folder to review completed appointments, inspo photos, & totals
              </p>
            </div>

            {/* Month Folder Tabs */}
            <div className="flex flex-wrap gap-2">
              {pastMonthFolders.map((folder) => {
                const isSelected = folder.key === selectedArchiveFolder;
                return (
                  <button
                    key={folder.key}
                    type="button"
                    onClick={() => setSelectedArchiveFolder(folder.key)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors shadow-sm flex items-center gap-1.5 ${
                      isSelected
                        ? "bg-slate-900 text-white"
                        : "bg-[#FFB5E7]/50 hover:bg-[#FFB5E7] text-slate-900"
                    }`}
                  >
                    <span>📁 {folder.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[11px] ${
                        isSelected
                          ? "bg-white/20 text-white"
                          : "bg-white/70 text-slate-800"
                      }`}
                    >
                      {folder.items.length}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {activeFolder && (
            <>
              <div className="relative border-l-2 border-slate-300 ml-3 space-y-6 pb-2">
                {activeFolder.items.map(renderBookingCard)}
              </div>

              <div className="mt-6 pt-4 border-t border-slate-200 flex justify-between items-center">
                <span className="text-sm font-semibold text-slate-700">
                  {activeFolder.label} Total ({activeFolder.items.length}{" "}
                  Appointments)
                </span>
                <div className="px-4 py-2 bg-slate-200 rounded-xl shadow-sm">
                  <span className="text-lg font-extrabold text-slate-900">
                    ${archiveFolderTotal.toFixed(2)}
                  </span>
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}
