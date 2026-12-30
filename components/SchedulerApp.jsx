'use client';

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CalendarDays, Search, Users, ClipboardList, Clock, X, History, UserRoundCheck, CloudRain, Pencil, ChevronLeft, ChevronRight, Plus, Trash2, Image as ImageIcon, BarChart3, Wand2, AlertTriangle, Copy, School, GripVertical, Maximize2, Tag, Smartphone, Columns3, Menu, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { EVENTS, STATUSES, TYPE_COLORS, PHOTOGRAPHERS, ASSISTANTS, SCHOOLS, loadApprovedReferenceData } from '../lib/scheduleData';
import AuthStatus from './AuthStatus';
import { createClient, hasSupabaseEnv } from '../lib/supabase/client';
import { SCHEDULER_VERSION, SCHEDULER_LAST_UPDATED } from '../lib/schedulerVersion';

const tabs = ['Overview', 'Calendar View', 'Mobile View', 'Carrie View', 'The Board', 'School List', 'Team Members', 'Business Intelligence', 'Admin'];
const DEFAULT_WEEKLY_ROLLOUT_CAPACITY = 25;
const MIN_WEEKLY_ROLLOUT_CAPACITY = 1;
const MAX_WEEKLY_ROLLOUT_CAPACITY = 50;
const EVENT_CHANGE_TRACKING_START_LABEL = 'August 21, 2026';
const NON_PRIMARY_PHOTOGRAPHER_EVENT_TYPES = new Set(['call or meeting', 'call/meeting', 'call / meeting', 'edit day', 'time off', 'personal appointment', 'time off / personal appointment', 'school holiday calendar']);

const USER_PERMISSION_ROLES = ['Admin', 'Photographer', 'Assistant'];
const USER_PERMISSION_ROLE_VALUES = {
  'Admin': 'admin',
  'Photographer': 'photographer',
  'Assistant': 'assistant'
};
const USER_PERMISSION_ROLE_LABELS = {
  admin: 'Admin',
  photographer: 'Photographer',
  assistant: 'Assistant',
  scheduler: 'Photographer',
  viewer_photographer: 'Photographer',
  viewer: 'Assistant'
};



function normalizePermissionRole(role) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'admin') return 'admin';
  if (clean === 'assistant' || clean === 'viewer' || clean === 'view_only') return 'assistant';
  return 'photographer';
}


const PHOTOGRAPHER_ALIASES = {
  steph: 'Stephanie',
  stephanie: 'Stephanie'
};

function canonicalPhotographerName(name = '') {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '';
  return PHOTOGRAPHER_ALIASES[trimmed.toLowerCase()] || trimmed;
}

function uniqueCanonicalPhotographers(names = []) {
  // Photographer array order is business-significant. For shoot/event types, the
  // first photographer is the primary point of contact; internal non-shoot types
  // keep the same order but intentionally do not display a primary marker. Set
  // preserves insertion order, so dedupe here must never become alphabetical.
  return Array.from(new Set((names || []).map(canonicalPhotographerName).filter(Boolean)));
}

function shouldMarkPrimaryPhotographer(eventOrType = '') {
  const rawType = typeof eventOrType === 'string'
    ? eventOrType
    : (eventOrType?.type || eventOrType?.event_type || '');
  const normalizedType = String(rawType || '').trim().toLowerCase();
  return !NON_PRIMARY_PHOTOGRAPHER_EVENT_TYPES.has(normalizedType);
}

function primaryPhotographerDisplayNames(names = [], eventOrType = '') {
  const markPrimary = shouldMarkPrimaryPhotographer(eventOrType);
  return uniqueCanonicalPhotographers(names).map((name, index) => markPrimary && index === 0 ? `${name}*` : name);
}

function formatPrimaryPhotographerList(names = [], fallback = '', eventOrType = '') {
  const displayNames = primaryPhotographerDisplayNames(names, eventOrType);
  return displayNames.length ? displayNames.join(', ') : fallback;
}

function getWeeklyRolloutCapacity(date = todayKey(), overrides = {}) {
  const weekStart = getSundayStart(date || todayKey());
  // v1.89–v1.96 stored rollout exceptions by Monday. Prefer the new Sunday key,
  // but accept the following Monday as a legacy fallback so existing capacity
  // overrides remain effective during the Sunday–Saturday migration.
  const raw = overrides?.[weekStart] ?? overrides?.[addDays(weekStart, 1)];
  const capacity = Number(raw);
  if (Number.isInteger(capacity) && capacity >= MIN_WEEKLY_ROLLOUT_CAPACITY && capacity <= MAX_WEEKLY_ROLLOUT_CAPACITY) return capacity;
  return DEFAULT_WEEKLY_ROLLOUT_CAPACITY;
}

function explicitCurrentPhotographerAssignments(names = [], allowedNames = PHOTOGRAPHERS) {
  const allowed = new Set((allowedNames || []).map(name => String(name || '').trim()).filter(Boolean));
  const rawNames = Array.isArray(names) ? names : [];
  return Array.from(new Set(rawNames
    .map(name => String(name || '').trim())
    .filter(name => name && allowed.has(name))));
}


function Pill({ children, className = '' }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${className}`}>{children}</span>;
}

function displayNameFromEmail(email = '') {
  const raw = String(email || '').trim();
  const local = raw.split('@')[0] || 'User';
  const known = {
    matt: 'Matt',
    matthew: 'Matt',
    carrie: 'Carrie',
    steph: 'Stephanie',
    stephanie: 'Stephanie',
    molly: 'Molly',
    beth: 'Beth',
    andrew: 'Andrew',
    erin: 'Erin'
  };
  const normalized = local.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (known[normalized]) return known[normalized];
  return local
    .replace(/[._-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ') || 'User';
}


function getEventAddedMeta(event = {}) {
  const history = String(event.history || '');
  const match = history.match(/\[added_by_meta name="([^"]*)" email="([^"]*)" at="([^"]*)"\]/);
  if (match) {
    const [, rawName, rawEmail, rawAt] = match;
    const email = rawEmail || '';
    const name = rawName || displayNameFromEmail(email || '');
    return {
      name: name || 'Before We Began Tracking',
      email,
      addedAt: rawAt || event.createdAt || '',
      source: 'manual'
    };
  }

  // If a brand-new Scheduler-created event was saved before added_by_meta existed
  // but has a same-moment edit marker, use that marker for the creator display.
  // This fixes recent manual additions without making old later edits look like authors.
  const edited = getEventLastEditedMeta(event);
  const sourceText = String(event.source || '').toLowerCase();
  const createdEditedMinutes = minutesBetweenDates(event.createdAt, edited?.editedAt);
  if (edited?.name && !sourceText.includes('import') && event.createdAt && createdEditedMinutes <= 10) {
    return { name: edited.name, email: edited.email || '', addedAt: event.createdAt || edited.editedAt || '', source: 'manual-inferred' };
  }

  // Do not otherwise infer the creator from the editor history. Older events may only have
  // last-edited metadata, and using that as Created By makes the latest editor
  // look like the original author. New Scheduler-created events receive an
  // explicit added_by_meta line when they are first saved.

  if (event.source === 'google_calendar_import') {
    return { name: 'Google Calendar Import', email: '', addedAt: event.createdAt || '', source: 'import' };
  }
  if (event.source && String(event.source).includes('import')) {
    return { name: 'Google Calendar Import', email: '', addedAt: event.createdAt || '', source: 'import' };
  }
  return { name: 'Before We Began Tracking', email: '', addedAt: event.createdAt || '', source: 'legacy' };
}

function makeEventAddedHistoryLine(authEmail = '') {
  const email = String(authEmail || '').trim();
  const name = displayNameFromEmail(email || 'User');
  const at = new Date().toISOString();
  return `[added_by_meta name="${name.replace(/"/g, "'")}" email="${email.replace(/"/g, '')}" at="${at}"]`;
}

function makeEventEditedHistoryLine(authEmail = '') {
  const email = String(authEmail || '').trim();
  const name = displayNameFromEmail(email || 'User');
  const at = new Date().toISOString();
  return `[last_edited_meta name="${name.replace(/"/g, "'")}" email="${email.replace(/"/g, '')}" at="${at}"]`;
}

function getEventLastEditedMeta(event = {}) {
  const history = String(event.history || '');
  const matches = [...history.matchAll(/\[last_edited_meta name="([^"]*)" email="([^"]*)" at="([^"]*)"\]/g)];
  if (matches.length) {
    const match = matches[matches.length - 1];
    const [, rawName, rawEmail, rawAt] = match;
    const email = rawEmail || '';
    const name = rawName || displayNameFromEmail(email || '');
    return { name: name || displayNameFromEmail(email || '') || 'Unknown Editor', email, editedAt: rawAt || event.updatedAt || '', source: 'manual' };
  }
  // Do not infer Last Edited from updatedAt alone. Creation can set updatedAt, and older/imported
  // rows do not reliably know who edited them. Only show Last Edited after the app records
  // an explicit last_edited_meta line.
  return null;
}

function formatEventMetaDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const datePart = `${date.getMonth() + 1}/${date.getDate()}/${String(date.getFullYear()).slice(-2)}`;
  const timePart = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${datePart} ${timePart}`;
}

function minutesBetweenDates(a, b) {
  const aTime = new Date(a || 0).getTime();
  const bTime = new Date(b || 0).getTime();
  if (!Number.isFinite(aTime) || !Number.isFinite(bTime)) return Infinity;
  return Math.abs(aTime - bTime) / 60000;
}

function stripInternalEventMeta(history = '') {
  return String(history || '')
    .replace(/\n?\[added_by_meta[^\]]*\]/g, '')
    .replace(/\n?\[last_edited_meta[^\]]*\]/g, '')
    .trim();
}

function auditValuesEqual(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function auditList(value = []) {
  return (Array.isArray(value) ? value : []).map(item => String(item || '').trim()).filter(Boolean);
}

function auditListLabel(value = []) {
  const items = auditList(value);
  return items.length ? items.join(', ') : 'None';
}

function auditDateLabel(value = '') {
  if (!value) return 'None';
  try { return formatDate(value); } catch { return String(value); }
}

function auditTimeLabel(value = '') {
  if (!value || value === 'TBD') return 'TBD';
  try { return formatClockTime(value); } catch { return String(value); }
}

function makeAuditChange(field, label, before, after, summary = '') {
  return {
    field,
    label,
    before: before === undefined || before === null || before === '' ? 'None' : String(before),
    after: after === undefined || after === null || after === '' ? 'None' : String(after),
    summary: summary || `${label}: ${before || 'None'} → ${after || 'None'}`
  };
}

function assignmentAuditChange(field, singularLabel, pluralLabel, beforeNames = [], afterNames = [], prefix = '') {
  const before = auditList(beforeNames);
  const after = auditList(afterNames);
  if (auditValuesEqual(before, after)) return null;
  const added = after.filter(name => !before.includes(name));
  const removed = before.filter(name => !after.includes(name));
  const lead = prefix ? `${prefix}: ` : '';
  let summary = `${lead}${pluralLabel}: ${auditListLabel(before)} → ${auditListLabel(after)}`;
  if (added.length === 1 && !removed.length) summary = `${lead}${singularLabel} added: ${added[0]}`;
  else if (removed.length === 1 && !added.length) summary = `${lead}${singularLabel} removed: ${removed[0]}`;
  return makeAuditChange(field, prefix ? `${prefix} ${pluralLabel}` : pluralLabel, auditListLabel(before), auditListLabel(after), summary);
}

function auditScalarLabel(value) {
  return value === undefined || value === null || value === '' ? 'None' : String(value);
}

function auditEventDateRangeLabel(event = {}) {
  if (!event?.date) return 'None';
  const start = auditDateLabel(event.date);
  const endDate = event.endDate || event.date;
  return endDate && endDate !== event.date ? `${start} – ${auditDateLabel(endDate)}` : start;
}

function auditRequiredPhotographerCount(event = {}) {
  if (isTimeOffEvent(event)) return 0;
  const explicit = Number(event.requiredPhotographers ?? event.required_photographers);
  if (Number.isFinite(explicit) && explicit > 0) return Math.max(1, Math.min(6, explicit));
  return Math.max(1, parseRequiredPhotographerCountFromTitle(event.title));
}

function auditRequiredAssistantCount(event = {}) {
  if (event.noAssistant) return 0;
  const explicit = Number(event.requiredAssistants ?? event.required_assistants);
  if (Number.isFinite(explicit) && explicit >= 0) return Math.max(0, Math.min(6, explicit));
  return parseRequiredAssistantCountFromTitle(event.title);
}

function auditScheduleLiveStatusLabel(status = '') {
  if (status === SCHEDULE_LIVE_HOLD_STATUS) return 'Shelved';
  if (status === SCHEDULE_LIVE_COMPLETE_STATUS) return 'Complete';
  return status || 'None';
}

function buildEventAuditChanges(previousEvent = null, nextEvent = {}) {
  if (!previousEvent) {
    return [makeAuditChange('created', 'Event', 'None', nextEvent.title || 'Event', 'Event created')];
  }

  const changes = [];
  const pushSimple = (field, label, before, after, formatter = value => value, summaryLabel = label) => {
    if (auditValuesEqual(before, after)) return;
    const beforeLabel = formatter(before);
    const afterLabel = formatter(after);
    changes.push(makeAuditChange(field, label, beforeLabel, afterLabel, `${summaryLabel}: ${auditScalarLabel(beforeLabel)} → ${auditScalarLabel(afterLabel)}`));
  };

  pushSimple('title', 'Event Title', previousEvent.title || '', nextEvent.title || '');
  pushSimple('type', 'Event Type', previousEvent.type || '', nextEvent.type || '');

  const previousSchool = previousEvent.canonicalSchool || '';
  const nextSchool = nextEvent.canonicalSchool || '';
  const schoolIdChanged = String(previousEvent.schoolId || '') !== String(nextEvent.schoolId || '');
  if (schoolIdChanged || previousSchool !== nextSchool) {
    changes.push(makeAuditChange('school', 'Associated School', previousSchool || 'None', nextSchool || 'None', `Associated School: ${previousSchool || 'None'} → ${nextSchool || 'None'}`));
  }

  const previousDateRange = auditEventDateRangeLabel(previousEvent);
  const nextDateRange = auditEventDateRangeLabel(nextEvent);
  if (previousDateRange !== nextDateRange) {
    changes.push(makeAuditChange('dateRange', 'Date / Date Range', previousDateRange, nextDateRange, `Date / Date Range: ${previousDateRange} → ${nextDateRange}`));
  }
  pushSimple('arrivalTime', 'Arrival Time', previousEvent.arrivalTime || '', nextEvent.arrivalTime || '', auditTimeLabel);
  pushSimple('time', 'Start Time', previousEvent.time || '', nextEvent.time || '', auditTimeLabel);
  pushSimple('requiredPhotographers', 'Photographer Count', auditRequiredPhotographerCount(previousEvent), auditRequiredPhotographerCount(nextEvent));
  pushSimple('requiredAssistants', 'Assistant Count', auditRequiredAssistantCount(previousEvent), auditRequiredAssistantCount(nextEvent));

  const previousDays = getScheduleLiveDayAssignments(previousEvent);
  const nextDays = getScheduleLiveDayAssignments(nextEvent);
  const hasPerDayAssignments = Object.keys(previousDays).length > 0 || Object.keys(nextDays).length > 0;
  if (!hasPerDayAssignments) {
    const photographerChange = assignmentAuditChange('photographers', 'Photographer', 'Photographers', uniqueCanonicalPhotographers(previousEvent.photographers || []), uniqueCanonicalPhotographers(nextEvent.photographers || []));
    if (photographerChange) changes.push(photographerChange);
    const assistantChange = assignmentAuditChange('assistants', 'Assistant', 'Assistants', previousEvent.assistants || [], nextEvent.assistants || []);
    if (assistantChange) changes.push(assistantChange);
  }

  if (Boolean(previousEvent.noAssistant) !== Boolean(nextEvent.noAssistant)) {
    const before = previousEvent.noAssistant ? 'No Assistant' : 'Assistants Allowed';
    const after = nextEvent.noAssistant ? 'No Assistant' : 'Assistants Allowed';
    changes.push(makeAuditChange('noAssistant', 'Assistant Setting', before, after, `Assistant Setting: ${before} → ${after}`));
  }

  if (hasPerDayAssignments && !auditValuesEqual(previousDays, nextDays)) {
    const dayKeys = Array.from(new Set([
      ...getEventDateKeys(previousEvent),
      ...getEventDateKeys(nextEvent),
      ...Object.keys(previousDays),
      ...Object.keys(nextDays)
    ])).sort();
    dayKeys.forEach(dateKey => {
      const beforePhotographers = getScheduleLivePhotographersForDate(previousEvent, dateKey);
      const afterPhotographers = getScheduleLivePhotographersForDate(nextEvent, dateKey);
      const dayPrefix = auditDateLabel(dateKey);
      const dayPhotographerChange = assignmentAuditChange(`day:${dateKey}:photographers`, 'Photographer', 'Photographers', beforePhotographers, afterPhotographers, dayPrefix);
      if (dayPhotographerChange) changes.push(dayPhotographerChange);

      const beforeAssistants = getScheduleLiveAssistantsForDate(previousEvent, dateKey);
      const afterAssistants = getScheduleLiveAssistantsForDate(nextEvent, dateKey);
      const dayAssistantChange = assignmentAuditChange(`day:${dateKey}:assistants`, 'Assistant', 'Assistants', beforeAssistants, afterAssistants, dayPrefix);
      if (dayAssistantChange) changes.push(dayAssistantChange);
    });
  }

  pushSimple('irm', 'IRM', previousEvent.irm ?? '', nextEvent.irm ?? '');

  const previousNoteHistory = getNoteHistory(previousEvent.noteAttribution);
  const nextNoteHistory = getNoteHistory(nextEvent.noteAttribution);
  const previousNoteById = new Map(previousNoteHistory.map(note => [String(note.id || ''), note]));
  const addedPictureDayNotes = nextNoteHistory.filter(note => !previousNoteById.has(String(note.id || '')));
  const updatedPictureDayNotes = nextNoteHistory.filter(note => {
    const previousNote = previousNoteById.get(String(note.id || ''));
    if (!previousNote) return false;
    return String(previousNote.text || '') !== String(note.text || '') || String(previousNote.editedAt || '') !== String(note.editedAt || '');
  });

  if (addedPictureDayNotes.length) {
    const summary = addedPictureDayNotes.length === 1 ? 'Picture Day Note Added' : `${addedPictureDayNotes.length} Picture Day Notes Added`;
    changes.push(makeAuditChange('pictureDayNoteAdded', 'Picture Day Note', 'None', summary, summary));
  }
  if (updatedPictureDayNotes.length) {
    const summary = updatedPictureDayNotes.length === 1 ? 'Picture Day Note Updated' : `${updatedPictureDayNotes.length} Picture Day Notes Updated`;
    changes.push(makeAuditChange('pictureDayNoteUpdated', 'Picture Day Note', 'Previous version', 'Updated version', summary));
  }
  if (String(previousEvent.notes || '') !== String(nextEvent.notes || '')) {
    changes.push(makeAuditChange('notes', 'Picture Day Note', 'Previous version', 'Updated version', 'Picture Day Note Updated'));
  }
  if (String(previousEvent.rainInfo || '') !== String(nextEvent.rainInfo || '')) {
    changes.push(makeAuditChange('rainInfo', 'Rain Information', 'Previous version', 'Updated version', 'Rain Information updated'));
  }

  const previousStatus = String(previousEvent.status || '');
  const nextStatus = String(nextEvent.status || '');
  const specialStatuses = new Set([SCHEDULE_LIVE_HOLD_STATUS, SCHEDULE_LIVE_COMPLETE_STATUS]);
  if (previousStatus !== nextStatus && (specialStatuses.has(previousStatus) || specialStatuses.has(nextStatus))) {
    changes.push(makeAuditChange('status', 'Schedule Live Status', previousStatus || 'None', nextStatus || 'None', `Schedule Live Status: ${auditScheduleLiveStatusLabel(previousStatus)} → ${auditScheduleLiveStatusLabel(nextStatus)}`));
  }

  if (Boolean(previousEvent.active !== false) !== Boolean(nextEvent.active !== false)) {
    const becameActive = nextEvent.active !== false;
    changes.push(makeAuditChange('active', 'Event Status', previousEvent.active === false ? 'Removed' : 'Active', becameActive ? 'Active' : 'Removed', becameActive ? 'Event restored' : 'Event removed'));
  }

  return changes;
}

function summarizeEventAuditChanges(changes = []) {
  const clean = (changes || []).filter(Boolean);
  if (!clean.length) return '';
  if (clean.length === 1) return clean[0].summary || clean[0].label || 'Event updated';
  if (clean.length === 2) return clean.map(change => change.summary || change.label).join('; ');
  return `${clean.length} event details changed`;
}

async function recordEventChangeLog(supabase, eventId, previousEvent, nextEvent, authEmail = '') {
  if (!supabase || !eventId) return { logged: false, changes: [], error: null };
  const changes = buildEventAuditChanges(previousEvent, nextEvent);
  if (!changes.length) return { logged: false, changes, error: null };
  const email = String(authEmail || '').trim();
  const payload = {
    event_id: eventId,
    changed_by_email: email || null,
    changed_by_name: displayNameFromEmail(email || 'User'),
    change_summary: summarizeEventAuditChanges(changes),
    changes
  };
  const { error } = await supabase.from('event_change_log').insert(payload);
  if (error) {
    console.warn('Event change history could not be recorded', error, payload);
    return { logged: false, changes, error };
  }
  return { logged: true, changes, error: null };
}

function normalizeEventChangeLogRow(row = {}) {
  const changes = Array.isArray(row.changes) ? row.changes : [];
  return {
    id: row.id,
    eventId: row.event_id,
    changedAt: row.changed_at || '',
    changedByEmail: row.changed_by_email || '',
    changedByName: row.changed_by_name || displayNameFromEmail(row.changed_by_email || ''),
    changeSummary: row.change_summary || summarizeEventAuditChanges(changes),
    changes
  };
}

function formatShortAttributionDate(value) {
  if (!value) return '';
  const raw = String(value);
  const hasTime = raw.includes('T');
  const date = new Date(hasTime ? raw : `${raw.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return raw;
  return `${date.getMonth() + 1}/${date.getDate()}/${String(date.getFullYear()).slice(-2)}`;
}

function formatAttributionTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatAttributionLabel(attribution) {
  const clean = normalizeAttribution(attribution);
  if (!clean?.name && !clean?.email) return '';
  const savedAt = clean.savedAt || clean.createdAt || clean.date;
  const time = formatAttributionTime(savedAt);
  const date = formatShortAttributionDate(savedAt || clean.date);
  return `${clean.name || displayNameFromEmail(clean.email)}${time ? ` • ${time}` : ''}${date ? ` ${date}` : ''}`;
}

function makeNoteAttribution(email) {
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  return {
    name: displayNameFromEmail(email),
    email: email || '',
    date,
    savedAt: now.toISOString()
  };
}

function normalizeAttribution(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  if (Array.isArray(value)) return { history: value };
  if (typeof value === 'object') return value;
  return null;
}

function getNoteHistory(attribution) {
  const clean = normalizeAttribution(attribution);
  const rawHistory = Array.isArray(clean?.history) ? clean.history : Array.isArray(clean?.notes) ? clean.notes : [];
  return rawHistory
    .map((entry, index) => ({
      id: entry.id || `${entry.savedAt || entry.createdAt || entry.date || 'note'}-${index}`,
      name: entry.name || displayNameFromEmail(entry.email || ''),
      email: entry.email || '',
      savedAt: entry.savedAt || entry.createdAt || entry.date || '',
      date: entry.date || (entry.savedAt ? String(entry.savedAt).slice(0, 10) : ''),
      text: String(entry.text || entry.note || entry.content || '').trim(),
      editedName: entry.editedName || entry.edited_by_name || entry.editedByName || '',
      editedEmail: entry.editedEmail || entry.edited_by_email || entry.editedByEmail || '',
      editedAt: entry.editedAt || entry.edited_at || entry.updatedAt || ''
    }))
    .filter(entry => entry.text)
    .sort((a, b) => new Date(b.savedAt || b.date || 0).getTime() - new Date(a.savedAt || a.date || 0).getTime());
}

// v2.19: note provenance is event-local metadata in the existing JSONB field.
// Explicitly mark copied notes only when opening a new duplicate; never infer
// provenance from an author's timestamp or rewrite an existing event.
function getCopiedPictureDayNoteSource(value) {
  if (!value || typeof value !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(value.date || ''))) return null;
  return value;
}

function copyPictureDayNoteAttribution(event = {}) {
  const previous = normalizeAttribution(event.noteAttribution) || {};
  const history = getNoteHistory(previous);
  const hasPlain = Boolean(String(event.notes || '').trim());
  if (!history.length && !hasPlain) return event.noteAttribution || null;
  const source = {
    eventId: event.duplicatedFromEventId || event.supabaseId || event.id || null,
    date: event.date,
    endDate: event.endDate || null
  };
  const prior = previous.inheritedPictureDayNotes || {};
  const byNoteId = Object.fromEntries(history.map(note => [String(note.id),
    getCopiedPictureDayNoteSource(prior.byNoteId?.[String(note.id)]) || source]));
  // Freeze fallback IDs on legacy history entries before adding any new notes.
  // Keep the original raw entry metadata and order intact.
  const rawHistory = Array.isArray(previous.history) ? previous.history : Array.isArray(previous.notes) ? previous.notes : [];
  const stableHistory = rawHistory.map((entry, index) => ({
    ...entry,
    id: entry.id || `${entry.savedAt || entry.createdAt || entry.date || 'note'}-${index}`
  }));
  return {
    ...previous,
    history: stableHistory,
    inheritedPictureDayNotes: {
      byNoteId,
      plainSource: hasPlain ? (getCopiedPictureDayNoteSource(prior.plainSource) || source) : null
    }
  };
}

function getPictureDayNoteGroups(attribution, notes, includeHistory = true) {
  const clean = normalizeAttribution(attribution) || {};
  const provenance = clean.inheritedPictureDayNotes || {};
  const current = { entries: [], hasPlain: false };
  const inherited = new Map();
  const groupFor = source => {
    if (!source) return current;
    const key = JSON.stringify([source.eventId || '', source.date, source.endDate || '']);
    if (!inherited.has(key)) inherited.set(key, { key, source, entries: [], hasPlain: false });
    return inherited.get(key);
  };
  if (includeHistory) getNoteHistory(clean).forEach(entry => {
    groupFor(getCopiedPictureDayNoteSource(provenance.byNoteId?.[String(entry.id)])).entries.push(entry);
  });
  if (String(notes || '').trim()) groupFor(getCopiedPictureDayNoteSource(provenance.plainSource)).hasPlain = true;
  return { current, inherited: [...inherited.values()].sort((a, b) => b.source.date.localeCompare(a.source.date)) };
}

function copiedPictureDayNotesHeading(source, eventDate) {
  return source.date.slice(0, 4) < String(eventDate || '').slice(0, 4)
    ? 'Notes From Previous Year' : 'Notes From Previous Event';
}

function getPictureDayNoteCount(event = {}) {
  const attributedCount = getNoteHistory(event.noteAttribution).length;
  const hasPlainImportedNote = Boolean(String(event.notes || '').trim());
  return attributedCount + (hasPlainImportedNote ? 1 : 0);
}

function markPlainPictureDayNoteEdited(attribution, email) {
  const previous = normalizeAttribution(attribution) || {};
  const now = new Date().toISOString();
  return {
    ...previous,
    plainNoteEditedName: displayNameFromEmail(email),
    plainNoteEditedEmail: email || '',
    plainNoteEditedAt: now
  };
}

function getPlainPictureDayNoteEditedLabel(attribution) {
  const clean = normalizeAttribution(attribution);
  const editedAt = clean?.plainNoteEditedAt || clean?.plain_note_edited_at || '';
  if (!editedAt) return '';
  const name = clean?.plainNoteEditedName || clean?.plain_note_edited_name || displayNameFromEmail(clean?.plainNoteEditedEmail || clean?.plain_note_edited_email || '');
  return `Edited by ${name || 'Unknown Editor'} • ${formatAttributionTime(editedAt)} ${formatShortAttributionDate(editedAt)}`;
}

function appendNoteHistory(attribution, email, text) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return normalizeAttribution(attribution);
  const now = new Date();
  const previous = normalizeAttribution(attribution) || {};
  const history = getNoteHistory(previous);
  const entry = {
    id: `note-${now.getTime()}`,
    name: displayNameFromEmail(email),
    email: email || '',
    text: cleanText,
    date: now.toISOString().slice(0, 10),
    savedAt: now.toISOString()
  };
  return { ...previous, history: [entry, ...history] };
}


function appendPlainSchoolNote(existingNotes, email, text) {
  const cleanText = String(text || '').trim();
  const existing = String(existingNotes || '').trim();
  if (!cleanText) return existing;
  const now = new Date();
  const who = displayNameFromEmail(email);
  const stamp = `${who} • ${formatAttributionTime(now.toISOString())} ${formatShortAttributionDate(now.toISOString())}`.trim();
  const block = `[${stamp}]\n${cleanText}`;
  return [existing, block].filter(Boolean).join('\n\n');
}


function getPlainSchoolNoteLabel(notes) {
  const text = String(notes || '').trim();
  if (!text) return 'School Notes';
  // Notes created inside Scheduler are stored as stamped plain text for backward-compatible persistence.
  // Imported legacy School Log notes usually do not have this Scheduler attribution stamp.
  const hasSchedulerStamp = /^\[[^\]]+•[^\]]+\]\s*\n/.test(text);
  return hasSchedulerStamp ? 'Saved School Note' : 'Imported from School Log';
}


function getVisiblePlainSchoolNotes(notes) {
  const text = String(notes || '').trim();
  if (!text) return '';
  const blocks = text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean);
  const visibleBlocks = blocks.filter(block => !/^\[[^\]]+•[^\]]+\]\s*\n/.test(block));
  return visibleBlocks.join('\n\n');
}

function countPlainSchoolNoteBlocks(notes) {
  const text = getVisiblePlainSchoolNotes(notes);
  if (!text) return 0;
  return text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).length || 0;
}

function editNoteHistory(attribution, noteId, email, text) {
  const cleanText = String(text || '').trim();
  if (!cleanText || !noteId) return normalizeAttribution(attribution);
  const now = new Date();
  const previous = normalizeAttribution(attribution) || {};
  const history = getNoteHistory(previous).map(entry => {
    if (entry.id !== noteId) return entry;
    return {
      ...entry,
      text: cleanText,
      editedName: displayNameFromEmail(email),
      editedEmail: email || '',
      editedAt: now.toISOString()
    };
  });
  return { ...previous, history };
}


const LINKIFIABLE_TEXT_PATTERN = /((?:https?:\/\/|www\.)[^\s<]+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;

function linkifiablePart(part = '') {
  const value = String(part || '');
  if (!value) return null;
  const isEmail = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(value);
  const isUrl = /^(?:https?:\/\/|www\.)/i.test(value);
  if (!isEmail && !isUrl) return null;

  let clean = value;
  let trailing = '';
  while (clean && /[),.;!?]$/.test(clean)) {
    trailing = clean.slice(-1) + trailing;
    clean = clean.slice(0, -1);
  }
  if (!clean) return null;
  const href = isEmail ? `mailto:${clean}` : (/^www\./i.test(clean) ? `https://${clean}` : clean);
  return { clean, trailing, href, isEmail };
}

function LinkifiedText({ text, className = '' }) {
  const value = String(text || '');
  const parts = value.split(LINKIFIABLE_TEXT_PATTERN);
  return (
    <div className={`whitespace-pre-wrap break-words ${className}`}>
      {parts.map((part, index) => {
        const link = linkifiablePart(part);
        if (!link) return <Fragment key={`text-${index}`}>{part}</Fragment>;
        return (
          <Fragment key={`link-${index}`}>
            <a
              href={link.href}
              target={link.isEmail ? undefined : '_blank'}
              rel={link.isEmail ? undefined : 'noreferrer noopener'}
              className="font-semibold text-sky-700 underline decoration-sky-300 underline-offset-2 transition hover:text-sky-900"
              onClick={(event) => event.stopPropagation()}
            >
              {link.clean}
            </a>
            {link.trailing}
          </Fragment>
        );
      })}
    </div>
  );
}

function AttributionPill({ attribution }) {
  const clean = normalizeAttribution(attribution);
  if (!clean?.name && !clean?.email) return null;
  const label = formatAttributionLabel(clean);
  return (
    <span title={clean.email ? `Saved by ${clean.email}` : 'Automatically generated note attribution'} className="inline-flex select-none items-center rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-2.5 py-1 text-[11px] font-semibold text-zinc-800 shadow-sm">
      {label}
    </span>
  );
}

function NoteHistoryList({ entries = [], emptyLabel = 'No notes yet.', canEdit = false, onEditNote = null, isSchoolHoliday = false }) {
  const [editingId, setEditingId] = useState(null);
  const [draftText, setDraftText] = useState('');
  if (!entries.length) return null;
  return (
    <div className="space-y-4">
      {entries.map(entry => {
        const isEditing = editingId === entry.id;
        const authorLabel = entry.name || displayNameFromEmail(entry.email || '') || 'Unknown Author';
        const savedAt = entry.savedAt || entry.date || '';
        const savedLabel = [formatAttributionTime(savedAt), formatShortAttributionDate(savedAt)].filter(Boolean).join(' ');
        const editedLabel = entry.editedAt ? `Edited by ${entry.editedName || displayNameFromEmail(entry.editedEmail || '')} • ${formatAttributionTime(entry.editedAt)} ${formatShortAttributionDate(entry.editedAt)}` : '';
        return (
          <div key={entry.id} className={isEditing ? 'rounded-2xl border-2 border-[#AEBB9E] bg-[#F8FAF7] p-3 shadow-sm' : ''}>
            {isEditing ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-[#AEBB9E]/70 bg-[#DDE8D2]/55 px-3 py-2">
                  <div className="text-[11px] font-black uppercase tracking-[0.14em] text-zinc-700">{isSchoolHoliday ? 'Editing this School Holiday Note' : 'Editing this Picture Day Note'}</div>
                  <div className="mt-1 text-[11px] font-semibold text-zinc-500">Originally saved by {authorLabel}{savedLabel ? ` • ${savedLabel}` : ''}</div>
                </div>
                <div className="rounded-xl border border-zinc-200 bg-white/75 px-3 py-2">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Original note</div>
                  <div className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-zinc-600">{entry.text}</div>
                </div>
                <label className="block">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-zinc-500">Updated note</div>
                  <textarea autoFocus value={draftText} onChange={(event) => setDraftText(event.target.value)} rows={4} className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 text-zinc-800 outline-none focus:border-[#AEBB9E]" />
                </label>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => { setEditingId(null); setDraftText(''); }} className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600">Cancel</button>
                  <button type="button" disabled={!String(draftText || '').trim()} onClick={async () => { const saved = await onEditNote(entry.id, draftText); if (saved !== false) { setEditingId(null); setDraftText(''); } }} className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Save Changes to This Note</button>
                </div>
              </div>
            ) : (
              <>
                <LinkifiedText text={entry.text} className="text-sm leading-6 text-zinc-800" />
                <div className="mt-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <AttributionPill attribution={entry} />
                    {editedLabel ? <div className="mt-1 text-[11px] font-semibold text-zinc-500">{editedLabel}</div> : null}
                  </div>
                  {canEdit && onEditNote ? (
                    <button type="button" onClick={() => { setEditingId(entry.id); setDraftText(entry.text); }} className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-600 transition hover:border-[#AEBB9E] hover:bg-[#DDE8D2]/40">Edit This Note</button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Shared event-only display: new notes first, then muted sections by true source.
// Reuse the existing editor and callbacks; no changes to note permissions or saves.
function PictureDayNoteGroups({ attribution, notes, eventDate, plainNote, includeHistory = true, canEdit = false, onEditNote = null, isSchoolHoliday = false, compact = false }) {
  const { current, inherited } = getPictureDayNoteGroups(attribution, notes, includeHistory);
  const renderGroup = group => (
    <>
      {group.entries.length ? <div className={compact ? '' : 'mt-3'}><NoteHistoryList entries={group.entries} isSchoolHoliday={isSchoolHoliday} canEdit={canEdit} onEditNote={onEditNote} /></div> : null}
      {group.hasPlain ? plainNote : null}
    </>
  );
  return (
    <>
      {renderGroup(current)}
      {inherited.map(group => (
        <div key={group.key} className={`rounded-xl border border-zinc-200 bg-zinc-100/80 ${compact ? 'mt-2 p-2' : 'mt-4 p-3'}`}>
          <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-600"><History size={14} />{copiedPictureDayNotesHeading(group.source, eventDate)}</div>
          <div className="mt-1 text-[11px] leading-4 text-zinc-500">Copied from {shortDate(group.source.date)}{group.source.endDate && group.source.endDate !== group.source.date ? ` – ${shortDate(group.source.endDate)}` : ''}. Information may be outdated; please review for this event.</div>
          <div className="mt-2 border-t border-zinc-200 pt-2">{renderGroup(group)}</div>
        </div>
      ))}
    </>
  );
}

function LoginRequiredNotice() {
  const [checked, setChecked] = useState(false);
  const [userEmail, setUserEmail] = useState(null);

  useEffect(() => {
    if (!hasSupabaseEnv()) {
      setChecked(true);
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setChecked(true);
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setUserEmail(data.session?.user?.email || null);
      setChecked(true);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserEmail(session?.user?.email || null);
      setChecked(true);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  if (!checked || userEmail) return null;

  return (
    <section className="rounded-[2.25rem] border-2 border-amber-400 bg-gradient-to-br from-amber-100 via-amber-50 to-orange-100 p-6 shadow-xl">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="max-w-3xl">
          <div className="inline-flex rounded-full border border-amber-500 bg-white/80 px-3 py-1 text-xs font-bold uppercase tracking-[0.2em] text-amber-900 shadow-sm">
            Login Required
          </div>

          <h2 className="mt-4 text-2xl font-black tracking-tight text-amber-950 sm:text-3xl">
            You are currently NOT logged in
          </h2>

          <p className="mt-3 text-base leading-7 text-amber-950">
            The calendar may appear normal at first glance, but shared Supabase data, saved changes, assignments, edits, and scheduling actions require login first.
          </p>

          <div className="mt-4 rounded-2xl border border-amber-300 bg-white/70 px-4 py-3 text-sm font-semibold text-amber-950 shadow-sm">
            If you proceed without logging in, your changes may not save or sync correctly.
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-3">
          <a
            href="/login"
            className="inline-flex min-h-14 items-center justify-center rounded-2xl bg-zinc-950 px-6 py-3 text-base font-bold text-white shadow-lg transition hover:-translate-y-0.5"
          >
            Login Now
          </a>

          <div className="text-center text-xs font-semibold uppercase tracking-wide text-amber-900">
            Shared scheduling requires authentication
          </div>
        </div>
      </div>
    </section>
  );
}

function CalendarColorKey() {
  const items = [
    ['Fall Picture Day', TYPE_COLORS['Fall Picture Day']],
    ['Spring Picture Day', TYPE_COLORS['Spring Picture Day']],
    ['Makeup Day', TYPE_COLORS['Makeup Day']],
    ['Sports', TYPE_COLORS.Sports],
    ['Seniors', TYPE_COLORS.Seniors],
    ['Special Events / Headshots / Family Photos', TYPE_COLORS['Special Event']],
    ['Rain Date', TYPE_COLORS['Rain Date']],
    ['Call or Meeting', TYPE_COLORS['Call or Meeting']],
    ['Edit Day', TYPE_COLORS['Edit Day']],
    ['Time Off / Personal Appointment', TYPE_COLORS['Time Off']],
    ['School Holiday Calendar', TYPE_COLORS['School Holiday Calendar']],
    ['Studio Assigned Schools (SAS)', TYPE_COLORS['Studio Assigned Schools (SAS)']]
  ];

  return (
    <div className="w-full max-w-full rounded-2xl border border-zinc-200 bg-white/75 px-2.5 py-2 shadow-sm sm:px-4 sm:py-2.5">
      <div className="text-center text-[10px] font-semibold uppercase tracking-wide text-zinc-500 sm:text-xs">Key</div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5 sm:mt-1.5 sm:gap-2">
        {items.map(([label, className]) => (
          <span key={label} className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[9px] font-semibold leading-4 sm:px-2.5 sm:py-1 sm:text-xs ${className}`}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

function monthKey(date) {
  return typeof date === 'string' && date.length >= 7 ? date.slice(0, 7) : '';
}

function monthLabel(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function daysInMonth(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month, 0).getDate();
}

function firstDayOffset(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).getDay();
}

function formatDate(date) {
  return new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

function shortDate(date) {
  return new Date(date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}


function pad2(value) {
  return String(value).padStart(2, '0');
}

function dateKeyFromParts(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function nthWeekdayOfMonth(year, month, weekday, occurrence) {
  const first = new Date(year, month - 1, 1, 12, 0, 0);
  const firstOffset = (weekday - first.getDay() + 7) % 7;
  return dateKeyFromParts(year, month, 1 + firstOffset + (occurrence - 1) * 7);
}

function lastWeekdayOfMonth(year, month, weekday) {
  const last = new Date(year, month, 0, 12, 0, 0);
  const offset = (last.getDay() - weekday + 7) % 7;
  return dateKeyFromParts(year, month, last.getDate() - offset);
}

function addHolidayDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function easterDateKey(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateKeyFromParts(year, month, day);
}

const MANUAL_HOLIDAYS_BY_YEAR = {
  2025: {
    '2025-09-23': ['Rosh Hashanah'],
    '2025-09-24': ['Rosh Hashanah'],
    '2025-10-02': ['Yom Kippur']
  },
  2026: {
    '2026-09-12': ['Rosh Hashanah'],
    '2026-09-13': ['Rosh Hashanah'],
    '2026-09-21': ['Yom Kippur']
  },
  2027: {
    '2027-10-02': ['Rosh Hashanah'],
    '2027-10-03': ['Rosh Hashanah'],
    '2027-10-11': ['Yom Kippur']
  },
  2028: {
    '2028-09-21': ['Rosh Hashanah'],
    '2028-09-22': ['Rosh Hashanah'],
    '2028-09-30': ['Yom Kippur']
  },
  2029: {
    '2029-09-10': ['Rosh Hashanah'],
    '2029-09-11': ['Rosh Hashanah'],
    '2029-09-19': ['Yom Kippur']
  }
};

function pushHoliday(map, dateKey, label) {
  if (!dateKey || !label) return;
  const current = map.get(dateKey) || [];
  if (!current.includes(label)) current.push(label);
  map.set(dateKey, current);
}

function getHolidayMapForYear(year) {
  const map = new Map();
  pushHoliday(map, dateKeyFromParts(year, 1, 1), "New Year's Day");
  pushHoliday(map, nthWeekdayOfMonth(year, 1, 1, 3), 'MLK Day');
  pushHoliday(map, dateKeyFromParts(year, 2, 14), "Valentine's Day");
  pushHoliday(map, nthWeekdayOfMonth(year, 2, 1, 3), 'Presidents Day');
  pushHoliday(map, dateKeyFromParts(year, 3, 17), "St. Patrick's Day");
  const easter = easterDateKey(year);
  pushHoliday(map, addHolidayDays(easter, -2), 'Good Friday');
  pushHoliday(map, easter, 'Easter');
  pushHoliday(map, nthWeekdayOfMonth(year, 5, 0, 2), "Mother's Day");
  pushHoliday(map, lastWeekdayOfMonth(year, 5, 1), 'Memorial Day');
  pushHoliday(map, nthWeekdayOfMonth(year, 6, 0, 3), "Father's Day");
  pushHoliday(map, dateKeyFromParts(year, 6, 19), 'Juneteenth');
  pushHoliday(map, dateKeyFromParts(year, 7, 4), 'Independence Day');
  pushHoliday(map, nthWeekdayOfMonth(year, 9, 1, 1), 'Labor Day');
  pushHoliday(map, nthWeekdayOfMonth(year, 10, 1, 2), 'Columbus Day / Indigenous Peoples Day');
  pushHoliday(map, dateKeyFromParts(year, 10, 31), 'Halloween');
  pushHoliday(map, dateKeyFromParts(year, 11, 11), 'Veterans Day');
  const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4);
  pushHoliday(map, thanksgiving, 'Thanksgiving');
  pushHoliday(map, addHolidayDays(thanksgiving, 1), 'Black Friday');
  pushHoliday(map, dateKeyFromParts(year, 12, 24), 'Christmas Eve');
  pushHoliday(map, dateKeyFromParts(year, 12, 25), 'Christmas Day');
  pushHoliday(map, dateKeyFromParts(year, 12, 31), "New Year's Eve");

  Object.entries(MANUAL_HOLIDAYS_BY_YEAR[year] || {}).forEach(([dateKey, labels]) => {
    labels.forEach(label => pushHoliday(map, dateKey, label));
  });
  return map;
}

function getHolidayLabels(dateKey) {
  const year = Number(String(dateKey || '').slice(0, 4));
  if (!year) return [];
  return getHolidayMapForYear(year).get(dateKey) || [];
}

function HolidayText({ date, className = '' }) {
  const holidays = getHolidayLabels(date);
  if (!holidays.length) return null;
  return (
    <span className={`min-w-0 truncate text-xs font-semibold italic leading-tight text-zinc-500 ${className}`} title={holidays.join(', ')}>
      {holidays.join(', ')}
    </span>
  );
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const LOCAL_MANUAL_EVENTS_KEY = 'ismile_manual_events_backup_v1';

function loadLocalManualEvents() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_MANUAL_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(event => event && event.id && event.date && event.title).map(event => ({ ...event, localBackupOnly: true })) : [];
  } catch (error) {
    console.warn('Could not load local manual events backup', error);
    return [];
  }
}

function saveLocalManualEvent(event) {
  if (typeof window === 'undefined' || !event?.id) return;
  try {
    const existing = loadLocalManualEvents();
    const without = existing.filter(item => item.id !== event.id && item.supabaseId !== event.supabaseId);
    const backupEvent = { ...event, localBackupOnly: event.localBackupOnly !== false };
    const next = [...without, backupEvent].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    window.localStorage.setItem(LOCAL_MANUAL_EVENTS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn('Could not save local manual event backup', error);
  }
}

function removeLocalManualEventBackup(event) {
  if (typeof window === 'undefined' || !event?.id) return;
  try {
    const existing = loadLocalManualEvents();
    const next = existing.filter(item => item.id !== event.id && item.supabaseId !== event.supabaseId);
    window.localStorage.setItem(LOCAL_MANUAL_EVENTS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn('Could not remove local manual event backup', error);
  }
}

function mergeEventsById(primary = [], backup = []) {
  const map = new Map();
  [...backup, ...primary].forEach(event => {
    if (!event) return;
    const key = event.supabaseId || event.id;
    if (!key) return;
    map.set(key, event);
  });
  return Array.from(map.values()).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

function supabaseEventRowStableKey(row = {}) {
  return String(row?.client_event_id || row?.id || '').trim();
}

function supabaseEventRowTimestamp(row = {}) {
  const value = Date.parse(row?.updated_at || row?.created_at || '');
  return Number.isFinite(value) ? value : 0;
}

function chooseCurrentSupabaseEventRow(current, candidate) {
  if (!current) return candidate;
  const currentTime = supabaseEventRowTimestamp(current);
  const candidateTime = supabaseEventRowTimestamp(candidate);
  if (candidateTime !== currentTime) return candidateTime > currentTime ? candidate : current;
  // If timestamps tie, prefer the later row in the authoritative Supabase read.
  // This is display/read-path deduplication only; no database rows are changed.
  return candidate;
}

function dedupeSupabaseEventRowsByStableIdentity(rows = []) {
  const byStableKey = new Map();
  (rows || []).forEach(row => {
    if (!row) return;
    const key = supabaseEventRowStableKey(row);
    if (!key) return;
    byStableKey.set(key, chooseCurrentSupabaseEventRow(byStableKey.get(key), row));
  });
  return Array.from(byStableKey.values()).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

function addDays(date, delta) {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isDateInEventRange(event, date) {
  if (!event || !date) return false;
  const start = event.date;
  const end = event.endDate || event.date;
  return Boolean(start) && date >= start && date <= end;
}

function getEventDateKeys(event) {
  if (!event?.date) return [];
  const start = event.date;
  const end = event.endDate || event.date;
  const keys = [];
  let cursor = start;
  let guard = 0;
  while (cursor <= end && guard < 370) {
    keys.push(cursor);
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return keys;
}

function isMultiDayScheduleEvent(event = {}) {
  return Boolean(event?.date && event?.endDate && event.endDate !== event.date);
}

function getScheduleLiveDayAssignments(event = {}) {
  const raw = event.scheduleLiveDayAssignments ?? event.schedule_live_day_assignments ?? {};
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function getScheduleLiveAssignmentForDate(event = {}, date = '') {
  const dayAssignments = getScheduleLiveDayAssignments(event);
  const assignment = date ? dayAssignments[date] : null;
  return assignment && typeof assignment === 'object' ? assignment : {};
}

function hasCurrentPerDayScheduleAssignments(event = {}) {
  if (!isMultiDayScheduleEvent(event)) return false;
  const dayAssignments = getScheduleLiveDayAssignments(event);
  // Only assignments for dates that still belong to this event count as current
  // per-day schedule data. Stale keys outside the present date range must not
  // change how the current schedule is interpreted.
  return getEventDateKeys(event).some(date => Object.prototype.hasOwnProperty.call(dayAssignments, date));
}

function getCurrentScheduleStaffForDate(event = {}, date = '') {
  const fallbackPhotographers = uniqueCanonicalPhotographers(event.photographers || []);
  // Assistant requirement is authoritative for the CURRENT schedule. Historical
  // assistant names can remain stored harmlessly, but an event explicitly set to
  // No Assistant / 0 Assistants Needed must resolve to zero current assistants in
  // every schedule-facing view.
  const assistantsAreCurrentlyRequired = !event.noAssistant && getRequiredAssistantCount(event) > 0;
  const fallbackAssistants = assistantsAreCurrentlyRequired && Array.isArray(event.assistants)
    ? event.assistants.filter(Boolean)
    : [];

  if (!date || !isMultiDayScheduleEvent(event)) {
    return { photographers: fallbackPhotographers, assistants: fallbackAssistants };
  }

  const dayAssignments = getScheduleLiveDayAssignments(event);
  const usesPerDaySchedule = hasCurrentPerDayScheduleAssignments(event);

  // Legacy multi-day events that have never had per-day Schedule Live staffing
  // continue to read their event-level crew. Once a multi-day event has current
  // per-day staffing, however, that data is authoritative for every date. A
  // missing date is therefore unassigned rather than an invitation to resurrect
  // an older event-level photographer/assistant value.
  if (!usesPerDaySchedule) {
    return { photographers: fallbackPhotographers, assistants: fallbackAssistants };
  }

  const hasSavedDayAssignment = Object.prototype.hasOwnProperty.call(dayAssignments, date);
  const assignment = hasSavedDayAssignment ? getScheduleLiveAssignmentForDate(event, date) : {};
  return {
    photographers: uniqueCanonicalPhotographers(Array.isArray(assignment.photographers) ? assignment.photographers : []),
    assistants: assistantsAreCurrentlyRequired && Array.isArray(assignment.assistants)
      ? assignment.assistants.filter(Boolean)
      : []
  };
}

function getScheduleLivePhotographersForDate(event = {}, date = '') {
  return getCurrentScheduleStaffForDate(event, date).photographers;
}

function getScheduleLiveAssistantsForDate(event = {}, date = '') {
  return getCurrentScheduleStaffForDate(event, date).assistants;
}

function getCurrentSchedulePhotographersForWholeEvent(event = {}) {
  const names = [];
  const seen = new Set();
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event?.date ? [event.date] : []);
  const add = (name) => {
    const canonical = canonicalPhotographerName(name);
    if (!canonical || seen.has(canonical)) return;
    seen.add(canonical);
    names.push(canonical);
  };
  if (eventDates.length) eventDates.forEach(date => getScheduleLivePhotographersForDate(event, date).forEach(add));
  else uniqueCanonicalPhotographers(event.photographers || []).forEach(add);
  return names;
}

function getCurrentScheduleAssistantsForWholeEvent(event = {}) {
  const names = [];
  const seen = new Set();
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event?.date ? [event.date] : []);
  const add = (name) => {
    const clean = String(name || '').trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    names.push(clean);
  };
  if (eventDates.length) eventDates.forEach(date => getScheduleLiveAssistantsForDate(event, date).forEach(add));
  else (event.assistants || []).filter(Boolean).forEach(add);
  return names;
}

function setScheduleLiveAssignmentForDate(event = {}, date = '', patch = {}) {
  const dayAssignments = { ...getScheduleLiveDayAssignments(event) };
  const current = { ...(dayAssignments[date] || {}) };
  dayAssignments[date] = { ...current, ...patch };
  return { ...event, scheduleLiveDayAssignments: dayAssignments };
}

function normalizeScheduleLiveDayAssignmentsForDates(event = {}, dates = []) {
  // Seed the editor from the same current-schedule resolver used everywhere
  // else. This prevents merely opening/editing a multi-day event from reviving
  // stale event-level staffing on dates that are currently unassigned.
  return (dates || []).reduce((map, date) => {
    map[date] = {
      photographers: getScheduleLivePhotographersForDate(event, date),
      assistants: getScheduleLiveAssistantsForDate(event, date)
    };
    return map;
  }, {});
}

function scheduleLiveDateMeetsPhotographerRequirement(event = {}, date = '') {
  return getScheduleLivePhotographersForDate(event, date).length >= getRequiredPhotographerCount(event);
}

function eventMeetsPerDayPhotographerRequirement(event = {}) {
  if (!isMultiDayScheduleEvent(event)) return eventMeetsPhotographerRequirement(event);
  const dates = getEventDateKeys(event);
  if (!dates.length) return false;
  return dates.every(date => scheduleLiveDateMeetsPhotographerRequirement(event, date));
}

function getMultiDayStaffingSummary(event = {}) {
  if (!isMultiDayScheduleEvent(event)) return null;
  const dates = getEventDateKeys(event);
  const requiredPhotographers = getRequiredPhotographerCount(event);
  const requiredAssistants = getRequiredAssistantCount(event);
  const incompletePhotographerDates = dates.filter(date => getScheduleLivePhotographersForDate(event, date).length < requiredPhotographers);
  const incompleteAssistantDates = event?.noAssistant || requiredAssistants <= 0
    ? []
    : dates.filter(date => getScheduleLiveAssistantsForDate(event, date).length < requiredAssistants);
  const totalDates = dates.length;
  return {
    totalDates,
    incompletePhotographerDates,
    incompleteAssistantDates,
    photographersComplete: incompletePhotographerDates.length === 0,
    assistantsComplete: incompleteAssistantDates.length === 0,
    fullyStaffed: incompletePhotographerDates.length === 0 && incompleteAssistantDates.length === 0
  };
}

function getMultiDayMainStaffingStatus(event = {}) {
  const summary = getMultiDayStaffingSummary(event);
  if (!summary) return null;
  const parts = [];
  if (summary.incompletePhotographerDates.length) {
    parts.push(`Needs Photographers (${summary.incompletePhotographerDates.length} of ${summary.totalDates} day${summary.totalDates === 1 ? '' : 's'} incomplete)`);
  }
  if (summary.incompleteAssistantDates.length) {
    parts.push(`Needs Assistants (${summary.incompleteAssistantDates.length} of ${summary.totalDates} day${summary.totalDates === 1 ? '' : 's'} incomplete)`);
  }
  return parts.length ? parts.join(' · ') : 'Fully Staffed';
}

function getEventStaffingByDate(event = {}, role = 'photographers') {
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event?.date ? [event.date] : []);
  return eventDates.map(date => ({
    date,
    names: role === 'assistants'
      ? getScheduleLiveAssistantsForDate(event, date).filter(Boolean)
      : getScheduleLivePhotographersForDate(event, date).filter(Boolean)
  }));
}

function sameStaffEveryDay(daily = []) {
  if (!daily.length) return false;
  const first = daily[0]?.names || [];
  return daily.every(item => {
    const names = item?.names || [];
    return names.length === first.length && names.every((name, index) => name === first[index]);
  });
}

function formatAssistantSlotNames(event = {}, names = []) {
  const required = getRequiredAssistantCount(event);
  if (event?.noAssistant || required <= 0) return '--';
  const assigned = (Array.isArray(names) ? names : []).filter(Boolean);
  const missing = Math.max(0, required - assigned.length);
  const parts = [...assigned];
  if (missing === 1) parts.push('TBD');
  else if (missing > 1) parts.push(`TBD ×${missing}`);
  return parts.length ? parts.join(', ') : '--';
}

function formatAssistantAssignmentForDate(event = {}, date = '') {
  const names = date
    ? getScheduleLiveAssistantsForDate(event, date)
    : (Array.isArray(event?.assistants) ? event.assistants.filter(Boolean) : []);
  return formatAssistantSlotNames(event, names);
}

function formatStaffingDisplay(event = {}, role = 'photographers') {
  const daily = getEventStaffingByDate(event, role);
  if (!daily.length) return role === 'assistants' ? formatAssistantSlotNames(event, []) : 'TBD';

  const formatNames = (names = []) => role === 'photographers'
    ? formatPrimaryPhotographerList(names, '', event)
    : formatAssistantSlotNames(event, names);
  const multiDay = isMultiDayScheduleEvent(event);
  const firstNames = daily[0]?.names || [];

  if (role === 'assistants' && (event?.noAssistant || getRequiredAssistantCount(event) <= 0)) return '--';

  if (multiDay && sameStaffEveryDay(daily) && (role === 'assistants' || firstNames.length)) {
    return `${formatNames(firstNames)} — All Days`;
  }

  if (multiDay) {
    return daily
      .map(item => `${shortDate(item.date)}: ${item.names.length || role === 'assistants' ? formatNames(item.names) : 'TBD'}`)
      .join('\n');
  }

  return role === 'assistants' ? formatNames(firstNames) : (firstNames.length ? formatNames(firstNames) : 'TBD');
}

function getMultiDayPhotographerDisplay(event = {}) {
  if (!isMultiDayScheduleEvent(event)) return null;
  return formatStaffingDisplay(event, 'photographers');
}

function findPhotographerMentionedInTitle(title = '', availablePhotographers = []) {
  const cleanTitle = String(title || '').toLowerCase();
  if (!cleanTitle) return '';
  const candidates = uniqueCanonicalPhotographers(availablePhotographers || [])
    .flatMap(name => {
      const aliases = [name];
      if (name === 'Stephanie') aliases.push('Steph');
      return aliases.map(alias => ({ name, alias }));
    })
    .sort((a, b) => b.alias.length - a.alias.length);
  const matches = candidates.filter(({ alias }) => {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${escaped.toLowerCase()}([^a-z]|$)`, 'i').test(cleanTitle);
  });
  const uniqueMatches = Array.from(new Set(matches.map(match => match.name)));
  return uniqueMatches.length === 1 ? uniqueMatches[0] : '';
}

function getEventDateKeysInRange(event, start, end) {
  return getEventDateKeys(event).filter(date => (!start || date >= start) && (!end || date <= end));
}

function getMonthDateRange(month) {
  return { start: `${month}-01`, end: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
}

function getMonthEventSegmentClass(event, date) {
  if (!event?.endDate || event.endDate === event.date) return 'rounded-xl';
  const isStart = date === event.date;
  const isEnd = date === event.endDate;
  if (isStart && isEnd) return 'rounded-xl';
  if (isStart) return 'rounded-l-xl rounded-r-sm';
  if (isEnd) return 'rounded-r-xl rounded-l-sm';
  return 'rounded-sm';
}

function getMonthEventSegmentLabel(event, date) {
  if (!event?.endDate || event.endDate === event.date) return `${event.localBackupOnly ? '⚠ ' : ''}${event.title}`;
  if (date === event.date) return `${event.localBackupOnly ? '⚠ ' : ''}${event.title}`;
  return `${event.localBackupOnly ? '⚠ ' : ''}↳ ${event.title}`;
}

function getEventDateLabel(event) {
  if (!event?.endDate || event.endDate === event.date) return formatDate(event?.date);
  return `${formatDate(event.date)} – ${formatDate(event.endDate)}`;
}

function formatClockTime(value) {
  if (value == null) return '';
  const raw = String(value).trim();
  if (!raw || raw.toUpperCase() === 'TBD') return raw;

  // Supabase/browser time inputs are stored as 24-hour HH:mm[:ss]. Keep the
  // stored value unchanged, but always present it to staff as a 12-hour clock.
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const suffix = hour >= 12 ? 'PM' : 'AM';
      const displayHour = hour % 12 || 12;
      return `${displayHour}:${String(minute).padStart(2, '0')} ${suffix}`;
    }
  }

  // Already-human labels/imported text are preserved rather than re-parsed.
  return raw;
}

// Arrival and start are independent, explicitly saved scheduling fields.
// Never derive either from event titles, Picture Day Notes, or inherited notes.
function getSavedEventTime(value) {
  const raw = String(value ?? '').trim();
  return !raw || raw.toUpperCase() === 'TBD' ? '' : raw;
}

function getEventTimeLabel(event) {
  if (String(event?.type || '').trim() === 'School Holiday Calendar') return 'All Day';
  const arrival = formatClockTime(getSavedEventTime(event?.arrivalTime));
  const start = formatClockTime(getSavedEventTime(event?.time));
  // Preserve the existing compact labels for non-shoot blocking events.
  if (isTimeOffEvent(event)) {
    if (arrival && start) return `Arrival ${arrival} · Start ${start}`;
    if (arrival) return `Arrival ${arrival}`;
    if (start) return `Start ${start}`;
    return 'Time TBD';
  }
  return `Arrival ${arrival || 'TBD'} · Start ${start || 'TBD'}`;
}

// Older imports saved AM/PM text in the dedicated time fields. Convert only
// those explicit field values for the native time picker, not the note text.
// The original stored value remains in form state until the user edits it.
function getEventTimeInputValue(value) {
  const raw = getSavedEventTime(value);
  const clock = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  const meridiem = raw.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (clock) {
    const hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) return `${String(hour).padStart(2, '0')}:${clock[2]}`;
  } else if (meridiem) {
    const hour = Number(meridiem[1]);
    const minute = Number(meridiem[2] || '00');
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      const hour24 = hour % 12 + (meridiem[3].toLowerCase() === 'pm' ? 12 : 0);
      return `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }
  return '';
}

function EventTimeInput({ label, value, onChange }) {
  const saved = getSavedEventTime(value);
  const inputValue = getEventTimeInputValue(value);
  return (
    <div className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
      <label className="block">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
        <input type="time" value={inputValue} onChange={e => onChange(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
      </label>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
        <span>{!saved ? 'TBD — enter manually.' : (!inputValue ? `Saved value: ${saved}` : 'Saved time — confirm before the event.')}</span>
      </div>
    </div>
  );
}

function weekBounds(date) {
  // Calendar, Schedule Live, and rollout capacity all use the same
  // Sunday–Saturday week so the visible date range and workload totals agree.
  const start = getSundayStart(date || todayKey());
  return { start, end: addDays(start, 6) };
}

function rolloutWeekBounds(date = todayKey()) {
  const start = getSundayStart(date || todayKey());
  return { start, end: addDays(start, 6) };
}


function getRolloutWeekOptionsForYear(year) {
  const numericYear = Number(year) || Number(todayKey().slice(0, 4));
  const yearStart = `${numericYear}-01-01`;
  const yearEnd = `${numericYear}-12-31`;
  let cursor = getSundayStart(yearStart);
  const weeks = [];
  let guard = 0;
  while (cursor <= yearEnd && guard < 54) {
    const end = addDays(cursor, 6);
    weeks.push({ start: cursor, end, label: `${shortDate(cursor)} – ${shortDate(end)}` });
    cursor = addDays(cursor, 7);
    guard += 1;
  }
  return weeks;
}

function displayStatus(status) {
  return status === 'Needs Photographers Assigned' ? 'Needs Photographers Assigned' : status;
}

function displayPhotographerAssignment(event) {
  const display = formatStaffingDisplay(event, 'photographers');
  if (display !== 'TBD') return display;
  if (isTimeOffEvent(event)) return '—';
  const required = Math.max(1, getRequiredPhotographerCount(event));
  return `Needs ${required} photographer${required === 1 ? '' : 's'} assigned`;
}

function isTimeOffEvent(event = {}) {
  const type = String(event?.type || event?.event_type || '').trim().toLowerCase();
  // School Holiday Calendar is an informational no-staff event. It shares the
  // same staffing/rollout exclusions as Time Off and Personal Appointment, but
  // remains its own editable event type and visual Calendar entry.
  return type === 'time off' || type === 'personal appointment' || type === 'school holiday calendar';
}

function isNeedsPhotographerAssignment(event) {
  if (!event || isTimeOffEvent(event)) return false;
  const status = String(event.status || '').trim().toLowerCase();
  if (status === 'schedule live complete') return false;

  // Staffing data is authoritative. Older imported/status values can remain stale
  // after photographers are assigned, especially for multi-day events. The
  // Overview column must therefore evaluate the actual assignment for every day
  // instead of using the parent event status as an additional reason to include it.
  return !eventMeetsPerDayPhotographerRequirement(event);
}


function eventMeetsAssistantRequirement(event = {}) {
  if (isTimeOffEvent(event) || event?.noAssistant) return true;
  const required = getRequiredAssistantCount(event);
  if (required <= 0) return true;
  if (isMultiDayScheduleEvent(event)) {
    const dates = getEventDateKeys(event);
    if (!dates.length) return false;
    return dates.every(date => getScheduleLiveAssistantsForDate(event, date).length >= required);
  }
  const assigned = Array.isArray(event.assistants) ? event.assistants.filter(Boolean).length : 0;
  return assigned >= required;
}

function isNeedsAssistantAssignment(event = {}) {
  if (!event || isTimeOffEvent(event) || event.noAssistant) return false;
  const required = getRequiredAssistantCount(event);
  if (required <= 0) return false;
  const status = String(event.status || '').trim().toLowerCase();
  if (status === 'schedule live complete') return false;
  return !eventMeetsAssistantRequirement(event);
}

function isRainWatchEvent(event = {}) {
  if (!event || isTimeOffEvent(event)) return false;
  const status = String(event.status || '').trim().toLowerCase();
  const type = String(event.type || event.event_type || '').trim().toLowerCase();
  const title = String(event.title || '').trim().toLowerCase();
  return status === 'rain watch' || type === 'rain date' || /\brain\s*(watch|date)\b/.test(title);
}

function displayAssistants(event) {
  return formatStaffingDisplay(event, 'assistants');
}

function normalizeSchoolLookupKey(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeSchoolMatchKey(value = '') {
  return normalizeSchoolLookupKey(value)
    .replace(/\bmiddle school and high school\b/g, 'ms hs')
    .replace(/\bmiddle and high school\b/g, 'ms hs')
    .replace(/\bmiddle school high school\b/g, 'ms hs')
    .replace(/\bmiddle high school\b/g, 'ms hs')
    .replace(/\bmiddle school\b/g, 'ms')
    .replace(/\bhigh school\b/g, 'hs')
    .replace(/\belementary school\b/g, 'elem')
    .replace(/\belementary\b/g, 'elem')
    .replace(/\band\b/g, '')
    .replace(/\bschool\b/g, '')
    .replace(/\bdistrict\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveSchoolListMatch(schoolName = '', schools = []) {
  const target = normalizeSchoolMatchKey(schoolName);
  if (!target) return null;

  const activeSchools = (schools || []).filter(school => school && school.active !== false && !school.mergedInto);
  const exact = activeSchools.find(school =>
    normalizeSchoolLookupKey(school.name) === normalizeSchoolLookupKey(schoolName) ||
    normalizeSchoolLookupKey(school.originalName || '') === normalizeSchoolLookupKey(schoolName)
  );
  if (exact) return exact;

  const normalizedExact = activeSchools.find(school => {
    const keys = [school.name, school.originalName, ...(school.mergedFrom || [])].filter(Boolean).map(normalizeSchoolMatchKey);
    return keys.includes(target);
  });
  if (normalizedExact) return normalizedExact;

  const candidates = activeSchools
    .map(school => {
      const keys = [school.name, school.originalName, ...(school.mergedFrom || [])].filter(Boolean).map(normalizeSchoolMatchKey);
      const bestScore = keys.reduce((score, key) => {
        if (!key) return score;
        if (key === target) return Math.max(score, 100);
        if (key.includes(target) || target.includes(key)) return Math.max(score, Math.min(key.length, target.length));
        const targetParts = target.split(' ').filter(Boolean);
        const keyParts = key.split(' ').filter(Boolean);
        const overlap = targetParts.filter(part => keyParts.includes(part)).length;
        return Math.max(score, overlap);
      }, 0);
      return { school, score: bestScore };
    })
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score || a.school.name.localeCompare(b.school.name));

  if (!candidates.length) return null;
  const [best, second] = candidates;
  if (!second || best.score > second.score) return best.school;
  return best.school;
}

let legacySchoolIrmSource = null;
let legacySchoolIrmLookup = new Map();
function getLegacySchoolIrmLookup() {
  if (legacySchoolIrmSource !== SCHOOLS) {
    legacySchoolIrmSource = SCHOOLS;
    legacySchoolIrmLookup = new Map(SCHOOLS.map(school => [normalizeSchoolLookupKey(school.name), school.irm]).filter(([, irm]) => irm !== undefined && irm !== null && irm !== ''));
  }
  return legacySchoolIrmLookup;
}


function resolveCurrentSchoolForEvent(event = {}, schools = []) {
  const linkedSchool = event?.schoolId
    ? (schools || []).find(school => school?.id === event.schoolId)
    : null;

  if (linkedSchool?.mergedInto) {
    const mergeTarget = (schools || []).find(school =>
      school?.active !== false &&
      !school?.mergedInto &&
      (school.originalName || school.name) === linkedSchool.mergedInto
    );
    if (mergeTarget) return mergeTarget;
  }

  if (linkedSchool?.active !== false && !linkedSchool?.mergedInto) return linkedSchool;
  return resolveSchoolListMatch(event?.canonicalSchool || '', schools);
}

function scrollSchedulerPageToTop() {
  if (typeof window === 'undefined') return;
  const scrollToTop = () => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  };
  scrollToTop();
  window.requestAnimationFrame(() => window.requestAnimationFrame(scrollToTop));
}

function getSchoolListIrmForEvent(event) {
  const SCHOOL_IRM_LOOKUP = getLegacySchoolIrmLookup();
  const candidates = [event?.canonicalSchool, event?.title].filter(Boolean);

  for (const candidate of candidates) {
    const directKey = normalizeSchoolLookupKey(candidate);
    if (SCHOOL_IRM_LOOKUP.has(directKey)) return SCHOOL_IRM_LOOKUP.get(directKey);
  }

  for (const candidate of candidates) {
    const eventKey = normalizeSchoolLookupKey(candidate);
    if (!eventKey) continue;

    for (const [schoolKey, irm] of SCHOOL_IRM_LOOKUP.entries()) {
      if (schoolKey && (eventKey.includes(schoolKey) || schoolKey.includes(eventKey))) return irm;
    }
  }

  return null;
}

function getEventIrm(event) {
  if (event?.irm !== undefined && event?.irm !== null && event?.irm !== '') return event.irm;

  // Makeup Days and Rain Dates often do not include IRM in the imported calendar title.
  // For those operational follow-up dates, pull the IRM from the matched School List account.
  if (event?.type === 'Makeup Day' || event?.type === 'Rain Date') {
    return getSchoolListIrmForEvent(event);
  }

  return null;
}

function EventCard({ event, onClick, compact = false, actionLabel = '', onAction = null, reserveCopySpace = false }) {
  return (
    <motion.button
      layout
      onClick={() => (onAction ? onAction(event) : onClick(event))}
      className="w-full rounded-2xl border border-zinc-200/80 bg-white/85 p-2.5 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-soft sm:p-3"
    >
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold leading-5 text-zinc-900 sm:truncate">{event.title}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-zinc-500 sm:text-xs">
            <span className="font-semibold text-zinc-600">{formatDate(event.date)}</span>
            <span>{getEventTimeLabel(event)}</span>
            {event.canonicalSchool ? <span className="min-w-0 break-words sm:truncate">{event.canonicalSchool}</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:flex-col sm:items-end">
          <Pill className={`${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'} text-[10px] sm:text-xs`}>{event.type === 'Studio Assigned Schools (SAS)' ? 'SAS' : event.type}</Pill>
          {getEventIrm(event) ? <Pill className="border-amber-200 bg-amber-50 text-[10px] text-amber-900 sm:text-xs">IRM {getEventIrm(event)}</Pill> : null}
        </div>
      </div>
      {!compact && (
        <div className="mt-1.5 space-y-0.5 text-[10px] leading-4 text-zinc-600 sm:mt-3 sm:space-y-1 sm:text-xs">
          <div>Photographers Assigned: {displayPhotographerAssignment(event)}</div>
          <div>Assistants: {displayAssistants(event)}</div>
        </div>
      )}
      {onAction && actionLabel ? (
        <div className="mt-2 flex justify-end sm:mt-3">
          <span className="rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2] px-3 py-1.5 text-xs font-bold text-zinc-900">{actionLabel}</span>
        </div>
      ) : null}
      {reserveCopySpace ? <div className="h-7" aria-hidden="true" /> : null}
    </motion.button>
  );
}

function addMonths(key, delta) {
  const [year, month] = key.split('-').map(Number);
  const d = new Date(year, month - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function Header({ query, setQuery, activeTab, setActiveTab, visibleTabs = tabs }) {
  const mobileViewCompact = activeTab === 'Mobile View' || activeTab === 'Calendar View';
  const showMobileSearch = activeTab === 'Calendar View';
  const primaryTabs = visibleTabs.filter(tab => tab !== 'Admin' && tab !== 'Business Intelligence');
  const showAdminTab = visibleTabs.includes('Admin');
  return (
    <header className={`relative z-20 border-b border-zinc-200/70 bg-[#F8FAF7]/95 shadow-[0_8px_24px_rgba(39,39,42,0.05)] backdrop-blur sm:sticky sm:top-0 sm:z-50 ${mobileViewCompact ? 'sm:py-0' : ''}`}>
      <div className="space-y-2 px-3 pb-2.5 pt-2 sm:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#AEBB9E] bg-white shadow-sm"><img src="/scheduler-icon-192.png" alt="" className="h-10 w-10 object-contain" /></span>
          <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[21px] font-bold leading-tight tracking-tight text-zinc-950">
            Scheduler <span className="text-sm font-medium tracking-normal text-zinc-500" title={`Last updated: ${SCHEDULER_LAST_UPDATED}`}>v{SCHEDULER_VERSION}</span>
          </h1>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={18} aria-hidden="true" />
          <input type="search" aria-label="Search Scheduler" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Scheduler…" className="h-11 w-full min-w-0 rounded-2xl border border-zinc-200 bg-white/90 pl-10 pr-11 text-base outline-none ring-sage/30 focus:ring-2" />
          {query ? <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-2xl text-zinc-500"><X size={17} /></button> : null}
        </div>
      </div>
      <div className="hidden sm:block">
      <div className={`mx-auto max-w-[1500px] ${mobileViewCompact ? 'px-2 sm:px-6' : 'px-4 sm:px-6'} ${mobileViewCompact ? 'py-2 sm:py-4' : 'py-3 sm:py-4'}`}>
        <div className={`flex flex-col lg:flex-row lg:items-center lg:justify-between ${mobileViewCompact ? 'gap-2 sm:gap-4' : 'gap-3 sm:gap-4'}`}>
          <div>
            <div className="flex items-center gap-3 sm:gap-4">
              <span className="inline-flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#AEBB9E] bg-white shadow-sm sm:h-28 sm:w-28 sm:rounded-3xl"><img src="/scheduler-icon-192.png" alt="Scheduler" className="h-12 w-12 object-contain sm:h-[6.5rem] sm:w-[6.5rem]" /></span>
              <div className="min-w-0">
                <h1 className={`${mobileViewCompact ? 'text-xl sm:text-3xl' : 'text-3xl'} font-semibold tracking-tight text-zinc-950`}>Scheduler v{SCHEDULER_VERSION}</h1>
                <div className="mt-0.5 text-[11px] font-semibold text-zinc-500 sm:text-xs">Last Updated: {SCHEDULER_LAST_UPDATED}</div>
                <p className="mt-2 hidden max-w-[31rem] text-sm leading-5 text-zinc-600 sm:block">A calm internal workspace for school picture days,<br />staffing, notes, and historical reference.</p>
              </div>
            </div>
          </div>
          <div className={`flex w-full flex-col lg:w-auto lg:min-w-[560px] ${mobileViewCompact ? 'gap-2 sm:gap-3' : 'gap-3'}`}>
            <label className={`${mobileViewCompact && !showMobileSearch ? 'hidden sm:block' : 'block'} relative`}>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search schools, events, contacts, notes..."
                className="w-full rounded-2xl border border-zinc-200 bg-white/80 py-3 pl-10 pr-4 text-sm outline-none ring-sage/30 transition focus:ring-4"
              />
            </label>
            <div className={`${mobileViewCompact ? 'hidden sm:flex' : 'flex'} justify-end`}><AuthStatus /></div>
            <nav className="hidden flex-col gap-2 sm:flex">
              <div className="flex flex-nowrap justify-start gap-2 overflow-x-auto lg:justify-end">
                {primaryTabs.map((tab) => (
                  <button key={tab} onClick={() => setActiveTab(tab)} className={`min-w-[96px] rounded-2xl px-3 py-2 text-sm font-medium transition ${activeTab === tab ? 'bg-zinc-900 text-white shadow-soft' : 'bg-white/75 text-zinc-700 hover:bg-white'}`}>
                    {tab}
                  </button>
                ))}
              </div>
              {showAdminTab ? (
                <div className="flex justify-end gap-2">
                  <button onClick={() => setActiveTab('Business Intelligence')} className={`rounded-2xl px-4 py-2 text-sm font-medium transition ${activeTab === 'Business Intelligence' ? 'bg-zinc-900 text-white shadow-soft' : 'bg-white/75 text-zinc-700 hover:bg-white'}`}>Business Intelligence</button>
                  <button onClick={() => setActiveTab('Admin')} className={`min-w-[96px] rounded-2xl px-3 py-2 text-sm font-medium transition ${activeTab === 'Admin' ? 'bg-zinc-900 text-white shadow-soft' : 'bg-white/75 text-zinc-700 hover:bg-white'}`}>
                    Admin
                  </button>
                </div>
              ) : null}
            </nav>
          </div>
        </div>
      </div>
      </div>
    </header>
  );
}


function MobileBottomNav({ activeTab, setActiveTab, visibleTabs = tabs }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef(null);
  const mobileTabs = [
    { label: 'Calendar', tab: 'Calendar View', icon: CalendarDays },
    { label: 'Mobile', tab: 'Mobile View', icon: Smartphone },
    { label: 'Board', tab: 'The Board', icon: Columns3 },
    { label: 'Schools', tab: 'School List', icon: School }
  ].filter(item => visibleTabs.includes(item.tab));
  const secondaryTabs = visibleTabs.filter(tab => !mobileTabs.some(item => item.tab === tab));
  const moreActive = !mobileTabs.some(item => item.tab === activeTab);
  const navigate = (tab) => {
    setMoreOpen(false);
    if (tab !== activeTab) {
      setActiveTab(tab);
      scrollSchedulerPageToTop();
    }
  };

  useEffect(() => { setMoreOpen(false); }, [activeTab]);
  useEffect(() => {
    if (!moreOpen) return;
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [moreOpen]);

  return (
    <>
      {moreOpen ? <button type="button" aria-label="Close more navigation" tabIndex={-1} onClick={() => setMoreOpen(false)} className="fixed inset-0 z-30 cursor-default bg-zinc-950/15 sm:hidden" /> : null}
      <nav aria-label="Mobile navigation" className="scheduler-mobile-nav fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white shadow-[0_-4px_20px_rgba(39,39,42,0.06)] sm:hidden">
        {moreOpen ? (
          <div id="scheduler-mobile-more" className="scheduler-mobile-more absolute inset-x-2 bottom-full mb-2 overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl">
            <div className="flex items-center justify-between gap-2 pb-2">
              <div className="text-sm font-bold text-zinc-900">More</div>
              <button type="button" aria-label="Close more navigation" onClick={() => { setMoreOpen(false); moreButtonRef.current?.focus(); }} className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-zinc-600"><X size={18} /></button>
            </div>
            <div className="space-y-1">
              {secondaryTabs.map(tab => (
                <button key={tab} type="button" onClick={() => navigate(tab)} aria-current={activeTab === tab ? 'page' : undefined} className={`flex min-h-11 w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-semibold ${activeTab === tab ? 'bg-[#DDE8D2] text-[#34482c]' : 'bg-zinc-50 text-zinc-700'}`}>
                  {tab}<ChevronRight size={16} aria-hidden="true" />
                </button>
              ))}
            </div>
            <div className="mt-3 border-t border-zinc-100 pt-3">
              <AuthStatus />
              <p className="mt-2 text-xs text-zinc-500">Scheduler v{SCHEDULER_VERSION} · Last updated {SCHEDULER_LAST_UPDATED}</p>
            </div>
          </div>
        ) : null}
        <div className="grid grid-cols-5 gap-0.5 px-1.5 py-1.5">
          {mobileTabs.map(({ label, tab, icon: Icon }) => (
            <button key={tab} type="button" onClick={() => navigate(tab)} aria-current={activeTab === tab ? 'page' : undefined} className={`flex min-h-[52px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1 text-[11px] font-semibold leading-tight transition ${activeTab === tab ? 'bg-[#DDE8D2] text-[#34482c]' : 'text-zinc-600 hover:bg-cream'}`}>
              <Icon size={22} strokeWidth={1.9} aria-hidden="true" /><span>{label}</span>
            </button>
          ))}
          <button ref={moreButtonRef} type="button" onClick={() => setMoreOpen(open => !open)} aria-expanded={moreOpen} aria-controls={moreOpen ? 'scheduler-mobile-more' : undefined} aria-current={moreActive ? 'page' : undefined} className={`flex min-h-[52px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1 text-[11px] font-semibold leading-tight transition ${moreActive || moreOpen ? 'bg-[#DDE8D2] text-[#34482c]' : 'text-zinc-600 hover:bg-cream'}`}>
            <Menu size={22} strokeWidth={1.9} aria-hidden="true" /><span>More</span>
          </button>
        </div>
      </nav>
    </>
  );
}

function MonthNavigator({ month, setMonth }) {
  return (
    <div className="mb-4 flex items-center justify-center gap-3">
      <button
        type="button"
        onClick={() => setMonth(addMonths(month, -1))}
        className="rounded-full border border-zinc-200 bg-white/85 p-2 text-zinc-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-white hover:shadow-soft"
        aria-label="Previous month"
      >
        <ChevronLeft size={20} />
      </button>
      <div className="min-w-[220px] rounded-full border border-zinc-200 bg-white/90 px-6 py-2 text-center text-base font-semibold text-zinc-900 shadow-sm">
        {monthLabel(month)}
      </div>
      <button
        type="button"
        onClick={() => setMonth(addMonths(month, 1))}
        className="rounded-full border border-zinc-200 bg-white/85 p-2 text-zinc-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-white hover:shadow-soft"
        aria-label="Next month"
      >
        <ChevronRight size={20} />
      </button>
    </div>
  );
}


function compactCrewList(event = {}, occurrenceDate = '') {
  const targetDate = occurrenceDate || event.instanceDate || event.date || '';
  const photographers = targetDate
    ? getScheduleLivePhotographersForDate(event, targetDate)
    : uniqueCanonicalPhotographers(event.photographers || []);
  const assistants = targetDate
    ? getScheduleLiveAssistantsForDate(event, targetDate)
    : (event.assistants || []).filter(Boolean);
  return [
    ...primaryPhotographerDisplayNames(photographers, event),
    targetDate ? formatAssistantAssignmentForDate(event, targetDate) : formatAssistantSlotNames(event, assistants)
  ].filter(Boolean);
}

function isTodayTomorrowCopyableShootEvent(event = {}) {
  const excludedTypes = new Set([
    'time off',
    'personal appointment',
    'time off / personal appointment',
    'call or meeting',
    'call/meeting',
    'call / meeting',
    'edit day',
    'school holiday calendar'
  ]);
  return !excludedTypes.has(String(event?.type || '').trim().toLowerCase());
}

function actualAssignedCrewForDate(event = {}, occurrenceDate = '') {
  const photographers = occurrenceDate
    ? getScheduleLivePhotographersForDate(event, occurrenceDate)
    : uniqueCanonicalPhotographers(event.photographers || []);
  const assistants = occurrenceDate
    ? getScheduleLiveAssistantsForDate(event, occurrenceDate)
    : (event.assistants || []).filter(Boolean);

  const result = [];
  const seen = new Set();
  [...photographers.map(canonicalPhotographerName), ...assistants].forEach(rawName => {
    const name = String(rawName || '').trim();
    const normalized = name.toLowerCase();
    if (!name || normalized === 'tbd' || normalized === '--' || seen.has(normalized)) return;
    seen.add(normalized);
    result.push(name);
  });
  return result;
}

function buildDayCopyText(title, dayEvents, occurrenceDate = '') {
  const copyableEvents = (dayEvents || []).filter(isTodayTomorrowCopyableShootEvent);
  if (!copyableEvents.length) return 'Nothing scheduled';
  const items = copyableEvents.map(event => {
    const crew = actualAssignedCrewForDate(event, occurrenceDate);
    return `${event.title || 'Untitled Event'}${crew.length ? ` (${crew.join(', ')})` : ''}`;
  });
  return items.join(', ');
}

function assignedCrewForWholeEvent(event = {}) {
  const photographerNames = [];
  const assistantNames = [];
  const seenPhotographers = new Set();
  const seenAssistants = new Set();
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event.date ? [event.date] : []);

  const addPhotographer = (name) => {
    const clean = canonicalPhotographerName(name);
    if (!clean || seenPhotographers.has(clean)) return;
    if (seenAssistants.has(clean)) {
      seenAssistants.delete(clean);
      const assistantIndex = assistantNames.indexOf(clean);
      if (assistantIndex >= 0) assistantNames.splice(assistantIndex, 1);
    }
    seenPhotographers.add(clean);
    photographerNames.push(clean);
  };
  const addAssistant = (name) => {
    const clean = String(name || '').trim();
    if (!clean || seenAssistants.has(clean) || seenPhotographers.has(clean)) return;
    seenAssistants.add(clean);
    assistantNames.push(clean);
  };

  if (eventDates.length) {
    eventDates.forEach(date => {
      getScheduleLivePhotographersForDate(event, date).forEach(addPhotographer);
      getScheduleLiveAssistantsForDate(event, date).forEach(addAssistant);
    });
  } else {
    uniqueCanonicalPhotographers(event.photographers || []).forEach(addPhotographer);
    (event.assistants || []).filter(Boolean).forEach(addAssistant);
  }

  const displayedPhotographers = photographerNames.map((name, index) =>
    index === 0 && shouldMarkPrimaryPhotographer(event) ? `${name}*` : name
  );
  return [...displayedPhotographers, ...assistantNames];
}

function buildOverviewEventCopyText(event = {}) {
  const crew = assignedCrewForWholeEvent(event);
  return `${event.title || 'Untitled Event'}${crew.length ? ` — ${crew.join(', ')}` : ''}`;
}

function TodayTomorrowList({ title, date, events, onClickEvent }) {
  const [copied, setCopied] = useState(false);
  const dayEvents = events
    .filter(event => isDateInEventRange(event, date) && !event?.removed)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));

  const copyDay = async () => {
    const text = buildDayCopyText(title, dayEvents, date);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      window.prompt('Copy this text:', text);
    }
  };

  return (
    <div className="rounded-3xl border border-zinc-200/80 bg-white/75 p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</div>
          <div className="mt-1 text-sm font-medium text-zinc-900">{formatDate(date)}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={copyDay} className="rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/70 px-3 py-1.5 text-xs font-black text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]">{copied ? 'Copied' : 'Copy'}</button>
          <Pill className="border-zinc-200 bg-cream text-zinc-700">{dayEvents.length}</Pill>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {dayEvents.length ? dayEvents.map(event => (
          <button
            key={event.id}
            type="button"
            onClick={() => onClickEvent?.(event)}
            className="block w-full rounded-2xl border border-zinc-100 bg-white/80 p-3 text-left transition hover:-translate-y-0.5 hover:border-[#AEBB9E] hover:bg-white hover:shadow-soft focus:outline-none focus:ring-4 focus:ring-[#AEBB9E]/30"
          >
            <div className="truncate text-sm font-semibold text-zinc-900">{event.title}</div>
            <div className="mt-1 truncate text-xs text-zinc-500">
              {compactCrewList(event, date).length ? <>Crew: {compactCrewList(event, date).join(', ')}</> : <>Needs photographers assigned</>}
            </div>
          </button>
        )) : <div className="rounded-2xl border border-dashed border-zinc-200 bg-cream/70 p-3 text-sm text-zinc-400">Nothing currently scheduled.</div>}
      </div>
    </div>
  );
}

function CurrentWeeklyRolloutCard({ events, rolloutCapacityOverrides = {} }) {
  const today = todayKey();
  const { start, end } = rolloutWeekBounds(today);
  const weekEvents = events.filter(event => event && event.date <= end && (event.endDate || event.date) >= start);
  const weeklyRollouts = getRolloutCountForDateRange(events, start, end);
  const weeklyCapacity = getWeeklyRolloutCapacity(start, rolloutCapacityOverrides);
  const capacity = getCapacityTone(weeklyRollouts, weeklyCapacity);
  const pct = Math.min(100, Math.round((weeklyRollouts / weeklyCapacity) * 100));
  const photographerSummary = getPhotographerRolloutSummaryForDateRange(events, start, end);

  return (
    <div tabIndex={0} className={`group relative rounded-3xl border p-4 shadow-sm outline-none ${capacity.className}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide opacity-75">Weekly Rollout</div>
          <div className="mt-1 text-sm font-medium">Current week: {shortDate(start)} – {shortDate(end)}</div>
        </div>
        <Pill className={`border-current bg-white/60 ${capacity.className}`}>{capacity.label}</Pill>
      </div>
      <div className="mt-5 text-3xl font-semibold">{weeklyRollouts} / {weeklyCapacity}</div>
      <div className="mt-1 text-xs font-semibold uppercase tracking-wide opacity-75">Photographer rollouts</div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/70">
        <div className={`h-full rounded-full ${capacity.barClassName}`} style={{ width: `${pct}%` }} />
      </div>

      <RolloutBreakdownTooltip start={start} end={end} summary={photographerSummary} />
    </div>
  );
}

function OperationalSummary({ events, onClickEvent, rolloutCapacityOverrides = {} }) {
  const today = todayKey();
  return (
    <section className="grid gap-3 lg:grid-cols-3">
      <TodayTomorrowList title="What We're Photographing Today" date={today} events={events} onClickEvent={onClickEvent} />
      <TodayTomorrowList title="What We're Photographing Tomorrow" date={addDays(today, 1)} events={events} onClickEvent={onClickEvent} />
      <CurrentWeeklyRolloutCard events={events} rolloutCapacityOverrides={rolloutCapacityOverrides} />
    </section>
  );
}

function OverviewControls({ viewMode, setViewMode, month, setMonth, selectedDate, setSelectedDate }) {
  return (
    <div className="mb-2 space-y-2 sm:mb-4 sm:space-y-4">
      <div className="flex flex-col gap-2 sm:gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Overview</h2>
          <p className="mt-0.5 text-xs text-zinc-600 sm:mt-1 sm:text-sm">Review open scheduling needs by month, week, or day.</p>
        </div>
        <div className="grid w-full grid-cols-3 rounded-2xl border border-zinc-200 bg-white/80 p-1 shadow-sm sm:inline-flex sm:w-auto">
          {['Month', 'Week', 'Day'].map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              className={`rounded-xl px-4 py-2 text-sm font-medium transition ${viewMode === mode ? 'bg-zinc-900 text-white shadow-sm' : 'text-zinc-700 hover:bg-white'}`}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>
      <CalendarNavigator viewMode={viewMode} month={month} setMonth={setMonth} selectedDate={selectedDate} setSelectedDate={setSelectedDate} />
    </div>
  );
}


function QuickAssignmentModal({ event, mode, photographers, assistants, onClose, onSave }) {
  const [selectedPhotographers, setSelectedPhotographers] = useState(event?.photographers || []);
  const [selectedAssistants, setSelectedAssistants] = useState(event?.assistants || []);
  const [noAssistant, setNoAssistant] = useState(Boolean(event?.noAssistant));
  if (!event) return null;

  const toggle = (name, setter) => setter(prev => prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]);
  const save = () => {
    const nextPhotographers = selectedPhotographers.map(canonicalPhotographerName).filter(Boolean);
    const next = {
      ...event,
      photographers: Array.from(new Set(nextPhotographers)),
      assistants: noAssistant ? [] : selectedAssistants,
      noAssistant,
      status: nextPhotographers.length ? 'Scheduled' : 'Needs Photographers Assigned'
    };
    onSave(next);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/30 p-3 sm:items-center">
      <div className="w-full max-w-xl rounded-[2rem] border border-zinc-200 bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Quick Assignment</div>
            <h2 className="mt-1 text-xl font-black text-zinc-950">{event.title}</h2>
            <p className="mt-1 text-sm text-zinc-500">{getEventDateLabel(event)} · {getEventTimeLabel(event)}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500"><X size={18} /></button>
        </div>

        {mode === 'needs-photographers' ? (
          <section className="mt-4">
            <h3 className="text-sm font-bold text-zinc-900">Photographer(s)</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {photographers.map(name => {
                const canonical = canonicalPhotographerName(name);
                const selectedNames = selectedPhotographers.map(canonicalPhotographerName);
                const selected = selectedNames.includes(canonical);
                const isPrimary = shouldMarkPrimaryPhotographer(event) && selected && selectedNames[0] === canonical;
                return <button key={name} type="button" onClick={() => toggle(canonical, setSelectedPhotographers)} className={`rounded-full border px-3 py-2 text-sm font-semibold ${selected ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700'}`}>{isPrimary ? `${canonical}*` : canonical}</button>;
              })}
            </div>
          </section>
        ) : null}

        <section className="mt-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-zinc-900">Assistant(s)</h3>
            <button type="button" onClick={() => setNoAssistant(prev => !prev)} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${noAssistant ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-600'}`}>No Assistant</button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {assistants.map(name => (
              <button key={name} type="button" onClick={() => { setNoAssistant(false); toggle(name, setSelectedAssistants); }} className={`rounded-full border px-3 py-2 text-sm font-semibold ${!noAssistant && selectedAssistants.includes(name) ? 'border-[#AEBB9E] bg-[#DDE8D2] text-zinc-900' : 'border-zinc-200 bg-white text-zinc-700'}`}>{name}</button>
            ))}
          </div>
        </section>

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-600">Cancel</button>
          <button type="button" onClick={save} className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white">Save Assignment</button>
        </div>
      </div>
    </div>
  );
}

function PlanningBoard({ events, onClick, onAddEvent, onQuickAssign, canEdit = true }) {
  const [copiedEventId, setCopiedEventId] = useState('');
  const overviewColumns = [
    {
      key: 'needs-photographers',
      title: 'Need Photographer(s) Assigned',
      filter: (event) => isNeedsPhotographerAssignment(event)
    },
    {
      key: 'needs-assistant',
      title: 'Need Assistant(s) Assigned',
      filter: (event) => isNeedsAssistantAssignment(event)
    },
    {
      key: 'sas',
      title: 'SASs',
      filter: (event) => event?.type === 'Studio Assigned Schools (SAS)'
    },
    {
      key: 'rain-watch',
      title: 'Rain Watch',
      filter: (event) => isRainWatchEvent(event)
    }
  ];

  const copyEvent = async (event) => {
    const text = buildOverviewEventCopyText(event);
    const key = event?.supabaseId || event?.id || event?.title || '';
    try {
      await navigator.clipboard.writeText(text);
      setCopiedEventId(key);
      window.setTimeout(() => setCopiedEventId(current => current === key ? '' : current), 1600);
    } catch (error) {
      window.prompt('Copy this text:', text);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      {canEdit ? (
        <div className="flex justify-end">
          <button type="button" onClick={onAddEvent} className="inline-flex items-center gap-2 rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5"><Plus size={16} /> Add Event</button>
        </div>
      ) : null}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(190px,0.78fr)]">
      {overviewColumns.map(column => {
        const columnEvents = events.filter(column.filter);
        return (
          <div key={column.key} className="overflow-hidden rounded-3xl border border-zinc-200/80 bg-white/45 p-2.5 sm:p-3">
            <div className="mb-2 flex items-center justify-between gap-2 sm:mb-3">
              <h2 className="min-w-0 text-[13px] font-semibold leading-4 text-zinc-800 sm:text-sm">{column.title}</h2>
              <Pill className="border-zinc-200 bg-white text-zinc-600">{columnEvents.length}</Pill>
            </div>
            <div className="space-y-2 md:max-h-[430px] md:overflow-y-auto md:overscroll-contain md:pr-1">{columnEvents.map(event => {
              const isQuickColumn = ['needs-photographers', 'needs-assistant'].includes(column.key);
              const copyKey = event?.supabaseId || event?.id || event?.title || '';
              return (
                <div key={event.id} className="relative">
                  <EventCard
                    event={event}
                    onClick={onClick}
                    compact={column.key === 'sas'}
                    onAction={canEdit && isQuickColumn ? (clickedEvent) => onQuickAssign?.(clickedEvent, column.key) : null}
                    reserveCopySpace
                  />
                  <button
                    type="button"
                    onClick={() => copyEvent(event)}
                    className="absolute bottom-2 right-2 z-10 rounded-full border border-zinc-200 bg-white/95 px-2.5 py-1 text-[10px] font-black text-zinc-600 shadow-sm transition hover:border-[#AEBB9E] hover:bg-[#DDE8D2]/60 hover:text-zinc-900"
                    aria-label={`Copy ${event.title} and assigned staff`}
                  >
                    {copiedEventId === copyKey ? 'Copied' : 'Copy'}
                  </button>
                </div>
              );
            })}</div>
          </div>
        );
      })}
      </div>
    </div>
  );
}

const POST_PRODUCTION_BOARD_TRACKING_START = '2026-09-02';
const POST_PRODUCTION_SELLING_RETENTION_MS = 4 * 24 * 60 * 60 * 1000;
const POST_PRODUCTION_DEADLINE_DAYS = 7;
const POST_PRODUCTION_UNASSIGNED_KEY = '__unassigned__';
const POST_PRODUCTION_EVENT_CONTROL_KEY = '__event__';
const POST_PRODUCTION_EVENT_TYPES = new Set([
  'Fall Picture Day',
  'Spring Picture Day',
  'Sports',
  'Seniors',
  'Makeup Day',
  'Family Photos',
  'Headshots',
  'Special Event',
  'Studio Assigned Schools (SAS)'
]);
const POST_PRODUCTION_STAGES = [
  { key: 'school_events', label: 'School Events' },
  { key: 'editing', label: 'Editing' },
  { key: 'cutting_retouching', label: 'Cutting/Retouching' },
  { key: 'uploaded', label: 'Uploaded' },
  { key: 'selling', label: 'Selling' }
];

function postProductionPhotographerKey(name = '') {
  const clean = canonicalPhotographerName(name).trim();
  return clean ? clean.toLowerCase() : POST_PRODUCTION_UNASSIGNED_KEY;
}

function postProductionTileId(eventId = '', photographerKey = POST_PRODUCTION_UNASSIGNED_KEY) {
  return `${String(eventId || '')}::${String(photographerKey || POST_PRODUCTION_UNASSIGNED_KEY)}`;
}

function postProductionAdminControlId(eventId = '', photographerKey = POST_PRODUCTION_EVENT_CONTROL_KEY) {
  return `${String(eventId || '')}::${String(photographerKey || POST_PRODUCTION_EVENT_CONTROL_KEY).trim().toLowerCase()}`;
}

function postProductionStageLabel(stage = '') {
  return POST_PRODUCTION_STAGES.find(item => item.key === stage)?.label || 'School Events';
}

function getPostProductionPhotographerEntries(event = {}) {
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event?.date ? [event.date] : []);
  const byKey = new Map();

  eventDates.forEach(date => {
    getScheduleLivePhotographersForDate(event, date).forEach(rawName => {
      const name = canonicalPhotographerName(rawName);
      if (!name) return;
      const key = postProductionPhotographerKey(name);
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.workDates.includes(date)) existing.workDates.push(date);
        existing.lastWorkDate = date;
        return;
      }
      byKey.set(key, {
        photographerKey: key,
        photographerName: name,
        workDates: [date],
        firstWorkDate: date,
        lastWorkDate: date
      });
    });
  });

  // Very old/imported events can occasionally lack staffing even after their shoot
  // date. Keep one neutral tile so the production job does not disappear from The
  // Board merely because a photographer assignment is missing.
  if (!byKey.size) {
    const fallbackDate = event?.endDate || event?.date || '';
    byKey.set(POST_PRODUCTION_UNASSIGNED_KEY, {
      photographerKey: POST_PRODUCTION_UNASSIGNED_KEY,
      photographerName: 'Unassigned',
      workDates: fallbackDate ? [fallbackDate] : [],
      firstWorkDate: event?.date || fallbackDate,
      lastWorkDate: fallbackDate
    });
  }

  const entries = Array.from(byKey.values());
  return entries.map((entry, index) => ({
    ...entry,
    index,
    total: entries.length,
    dueDate: entry.lastWorkDate ? addDays(entry.lastWorkDate, POST_PRODUCTION_DEADLINE_DAYS) : ''
  }));
}

function supabaseRowToPostProductionRecord(row = {}) {
  const photographerKey = String(row.photographer_key || POST_PRODUCTION_UNASSIGNED_KEY).trim().toLowerCase() || POST_PRODUCTION_UNASSIGNED_KEY;
  return {
    eventId: row.event_id || '',
    photographerKey,
    photographerName: row.photographer_name || (photographerKey === POST_PRODUCTION_UNASSIGNED_KEY ? 'Unassigned' : ''),
    tileId: postProductionTileId(row.event_id || '', photographerKey),
    stage: row.stage || 'school_events',
    stageChangedAt: row.stage_changed_at || row.created_at || '',
    createdBy: row.created_by || '',
    updatedBy: row.updated_by || '',
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || ''
  };
}

function supabaseRowToPostProductionAdminControl(row = {}) {
  const photographerKey = String(row.photographer_key || POST_PRODUCTION_EVENT_CONTROL_KEY).trim().toLowerCase() || POST_PRODUCTION_EVENT_CONTROL_KEY;
  return {
    eventId: row.event_id || '',
    photographerKey,
    controlId: postProductionAdminControlId(row.event_id || '', photographerKey),
    hiddenAt: row.hidden_at || '',
    hiddenBy: row.hidden_by || '',
    completedAt: row.completed_at || '',
    completedBy: row.completed_by || '',
    deletedAt: row.deleted_at || '',
    deletedBy: row.deleted_by || '',
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || ''
  };
}

function supabaseRowToPostProductionActivity(row = {}) {
  return {
    id: row.id || '',
    eventId: row.event_id || '',
    eventTitle: row.event_title || '',
    photographerKey: row.photographer_key || '',
    photographerName: row.photographer_name || '',
    actionType: row.action_type || '',
    actionText: row.action_text || '',
    fromStage: row.from_stage || '',
    toStage: row.to_stage || '',
    actorEmail: row.actor_email || '',
    createdAt: row.created_at || ''
  };
}

function postProductionActivityDetail(item = {}) {
  switch (item.actionType) {
    case 'stage_moved':
      return `${postProductionStageLabel(item.fromStage)} → ${postProductionStageLabel(item.toStage)}`;
    case 'tile_done':
      return 'Marked Done';
    case 'event_hidden':
      return 'Hidden from The Board';
    case 'event_restored':
      return 'Restored to The Board';
    case 'event_deleted_from_board':
      return 'Permanently removed from The Board';
    case 'note_added':
      return 'Added Post-Production Note';
    case 'note_edited':
      return 'Edited Post-Production Note';
    default: {
      let text = String(item.actionText || 'Board activity').trim();
      const actor = displayNameFromEmail(item.actorEmail || '') || '';
      if (actor && text.toLowerCase().startsWith(`${actor.toLowerCase()}:`)) {
        text = text.slice(actor.length + 1).trim();
      }
      return text;
    }
  }
}

function supabaseRowToPostProductionNote(row = {}) {
  return {
    id: row.id || '',
    eventId: row.event_id || '',
    text: String(row.note_text || '').trim(),
    createdBy: row.created_by || '',
    createdAt: row.created_at || '',
    editedBy: row.edited_by || '',
    editedAt: row.edited_at || '',
    updatedAt: row.updated_at || row.created_at || ''
  };
}

function sortPostProductionNotesNewestFirst(notes = []) {
  return [...(notes || [])].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
}

function isPostProductionBoardEligibleEvent(event = {}, today = todayKey()) {
  if (!event?.supabaseId || event.active === false) return false;
  if (!POST_PRODUCTION_EVENT_TYPES.has(event.type)) return false;
  const firstDate = String(event.date || '');
  return firstDate >= POST_PRODUCTION_BOARD_TRACKING_START && firstDate <= today;
}

function isPostProductionRecordHidden(record = null, now = Date.now()) {
  if (!record || record.stage !== 'selling' || !record.stageChangedAt) return false;
  const changedAt = new Date(record.stageChangedAt).getTime();
  return Number.isFinite(changedAt) && changedAt > 0 && now - changedAt >= POST_PRODUCTION_SELLING_RETENTION_MS;
}

function postProductionDateDiffInDays(fromDate = '', toDate = '') {
  if (!fromDate || !toDate) return 0;
  const from = new Date(`${fromDate}T12:00:00`).getTime();
  const to = new Date(`${toDate}T12:00:00`).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / (24 * 60 * 60 * 1000));
}

function formatPostProductionDueDate(date = '') {
  if (!date) return '';
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return '';
  return `${parsed.getMonth() + 1}/${parsed.getDate()}`;
}

function postProductionDeadlineLabel(tile = {}, stage = 'school_events', today = todayKey()) {
  if (stage === 'selling') return 'Completed';
  if (!tile?.dueDate) return '';
  const days = postProductionDateDiffInDays(today, tile.dueDate);
  const due = formatPostProductionDueDate(tile.dueDate);
  if (days > 1) return `Due ${due} - ${days} Days Left`;
  if (days === 1) return `Due ${due} - 1 Day Left`;
  if (days === 0) return `Due ${due} - Today`;
  const overdue = Math.abs(days);
  return `Due ${due} - ${overdue} Day${overdue === 1 ? '' : 's'} Overdue`;
}

// Presentation-only grouping: stage ownership is still read exclusively from the
// existing photographer Board records. No record is saved when the order changes.
const POST_PRODUCTION_URGENCY_GROUPS = [
  { key: 'overdue', label: 'Overdue', color: 'text-rose-700' },
  { key: 'soon', label: 'Due Soon', color: 'text-amber-800' },
  { key: 'upcoming', label: 'Upcoming', color: 'text-zinc-600' }
];

function postProductionUrgencyGroup(tile = {}, today = todayKey()) {
  if (!tile.dueDate) return 'upcoming';
  const daysRemaining = postProductionDateDiffInDays(today, tile.dueDate);
  if (daysRemaining < 0) return 'overdue';
  if (daysRemaining <= 3) return 'soon';
  return 'upcoming';
}

function sortPostProductionTilesByUrgency(tiles = [], today = todayKey()) {
  const groupOrder = { overdue: 0, soon: 1, upcoming: 2 };
  return [...tiles].sort((a, b) => {
    const urgencyDifference = groupOrder[postProductionUrgencyGroup(a, today)] - groupOrder[postProductionUrgencyGroup(b, today)];
    if (urgencyDifference) return urgencyDifference;
    // The nearer deadline goes first. Missing deadlines remain at the end.
    const dueDifference = String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
    if (dueDifference) return dueDifference;
    // Stable sorting retains the existing chronological/event order on ties.
    return 0;
  });
}

function postProductionCompactDateLabel(event = {}) {
  const dates = getEventDateKeys(event);
  const start = dates[0] || event?.date || '';
  const end = dates[dates.length - 1] || event?.endDate || start;
  if (!start) return '';
  const startDate = new Date(`${start}T12:00:00`);
  const endDate = new Date(`${end}T12:00:00`);
  if (Number.isNaN(startDate.getTime())) return '';
  const startMonth = startDate.toLocaleDateString('en-US', { month: 'short' });
  const startDay = startDate.getDate();
  if (!end || end === start || Number.isNaN(endDate.getTime())) return `${startMonth} ${startDay}`;
  const endMonth = endDate.toLocaleDateString('en-US', { month: 'short' });
  const endDay = endDate.getDate();
  return startMonth === endMonth ? `${startMonth} ${startDay}–${endDay}` : `${startMonth} ${startDay}–${endMonth} ${endDay}`;
}

function postProductionLinkedSummary(partners = [], recordsByTileId = {}) {
  if (!partners.length) return '';
  const counts = new Map();
  for (const partner of partners) {
    const stage = recordsByTileId[partner.tileId]?.stage || 'school_events';
    const label = postProductionStageLabel(stage);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const total = partners.length;
  if (counts.size === 1) {
    const label = Array.from(counts.keys())[0];
    return `↔ ${total} linked - ${total > 1 ? 'all ' : ''}${label}`;
  }
  const order = POST_PRODUCTION_STAGES.map(item => item.label);
  const pieces = Array.from(counts.entries())
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([label, count]) => `${count} ${label}`);
  return `↔ ${total} linked - ${pieces.join(' / ')}`;
}

function PostProductionBoardDetailsModal({ tile, record, linkedTiles = [], recordsByTileId = {}, notes = [], canEdit, saving = false, noteSaving = false, onClose, onMove, onAddNote, onEditNote, onViewEvent }) {
  const [newNoteDraft, setNewNoteDraft] = useState('');
  const [editingNoteId, setEditingNoteId] = useState('');
  const [editingNoteDraft, setEditingNoteDraft] = useState('');
  const event = tile?.event || null;
  const stage = record?.stage || 'school_events';
  const sortedNotes = sortPostProductionNotesNewestFirst(notes);

  useEffect(() => {
    setNewNoteDraft('');
    setEditingNoteId('');
    setEditingNoteDraft('');
  }, [tile?.tileId]);

  const addNote = async () => {
    const text = String(newNoteDraft || '').trim();
    if (!event || !text || noteSaving) return;
    const saved = await onAddNote?.(event, text);
    if (saved) setNewNoteDraft('');
  };

  const saveNoteEdit = async (noteId) => {
    const text = String(editingNoteDraft || '').trim();
    if (!event || !noteId || !text || noteSaving) return;
    const saved = await onEditNote?.(event, noteId, text);
    if (saved) {
      setEditingNoteId('');
      setEditingNoteDraft('');
    }
  };

  return (
    <AnimatePresence>
      {event && tile ? (
        <motion.div className="fixed inset-0 z-[70] flex items-end justify-center bg-zinc-950/35 p-2 backdrop-blur-sm sm:items-center sm:p-5" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-[2rem] border border-zinc-200 bg-[#F8FAF7] p-4 shadow-2xl sm:p-6" initial={{ y: 18, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 18, opacity: 0 }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-black uppercase tracking-[0.18em] text-zinc-500">The Board</div>
                <h2 className="mt-1 text-xl font-black leading-tight text-zinc-950 sm:text-2xl">{event.title}</h2>
                <div className="mt-1 text-sm font-semibold text-zinc-500">{getEventDateLabel(event)} · {event.type}</div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-bold text-zinc-800">
                  <span>{tile.photographerName}</span>
                  {tile.total > 1 ? <span className="rounded-full border border-zinc-300 bg-white px-2 py-0.5 text-[11px] font-bold text-zinc-600">↔ {tile.index + 1} of {tile.total}</span> : null}
                </div>
              </div>
              <button type="button" onClick={onClose} className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500 shadow-sm hover:text-zinc-900" aria-label="Close Board details"><X size={18} /></button>
            </div>

            {linkedTiles.length > 1 ? (
              <section className="mt-3 rounded-2xl border border-zinc-200 bg-white/80 px-3 py-2.5">
                <div className="text-[10px] font-black uppercase tracking-wide text-zinc-500">Staff Progress</div>
                <div className="mt-1.5 grid gap-1 sm:grid-cols-2">
                  {linkedTiles.map(linkedTile => {
                    const linkedRecord = recordsByTileId[linkedTile.tileId] || null;
                    const linkedStage = linkedRecord?.stage || 'school_events';
                    const isCurrent = linkedTile.tileId === tile.tileId;
                    return (
                      <div key={linkedTile.tileId} title={`${linkedTile.photographerName}: ${postProductionStageLabel(linkedStage)} · ${postProductionDeadlineLabel(linkedTile, linkedStage)}`} className={`flex min-w-0 items-center justify-between gap-2 rounded-xl border px-2 py-1.5 ${isCurrent ? 'border-zinc-400 bg-zinc-50' : 'border-zinc-100 bg-white'}`}>
                        <div className="min-w-0 truncate text-xs font-bold text-zinc-800">{linkedTile.photographerName} <span className="text-[10px] font-semibold text-zinc-400">{linkedTile.index + 1}/{linkedTile.total}</span></div>
                        <span className="shrink-0 rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-[10px] font-bold text-zinc-700">{postProductionStageLabel(linkedStage)}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <section className="mt-5">
              <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Board Status — {tile.photographerName}</div>
              <div className="mt-2 grid gap-2 sm:grid-cols-5">
                {POST_PRODUCTION_STAGES.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    disabled={!canEdit || saving || item.key === stage}
                    onClick={() => onMove(tile, item.key)}
                    className={`rounded-2xl border px-3 py-2 text-xs font-bold transition ${item.key === stage ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50'} disabled:cursor-default disabled:opacity-70`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="mt-2 text-xs font-semibold text-zinc-500">{postProductionDeadlineLabel(tile, stage)}</div>
              {stage === 'selling' ? <div className="mt-1 text-xs text-zinc-500">This photographer tile disappears from the active Board after 4 days. The Board record and shared Post-Production Notes remain stored.</div> : null}
            </section>

            <section className="mt-5 rounded-3xl border border-zinc-200 bg-white/80 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Post-Production Notes ({sortedNotes.length})</div>
                <div className="text-[11px] font-semibold text-zinc-400">Shared by this event · Separate from Picture Day Notes</div>
              </div>

              <div className="mt-4 space-y-4">
                {sortedNotes.map(note => {
                  const isEditing = editingNoteId === note.id;
                  const creatorName = displayNameFromEmail(note.createdBy || '') || note.createdBy || 'Unknown User';
                  const editedName = displayNameFromEmail(note.editedBy || '') || note.editedBy || 'Unknown User';
                  return (
                    <div key={note.id} className={`rounded-2xl border p-3 ${isEditing ? 'border-[#AEBB9E] bg-[#F8FAF7]' : 'border-zinc-100 bg-white'}`}>
                      {isEditing ? (
                        <div className="space-y-2">
                          <textarea value={editingNoteDraft} onChange={(e) => setEditingNoteDraft(e.target.value)} rows={4} className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 text-zinc-800 outline-none focus:border-[#AEBB9E]" />
                          <div className="flex justify-end gap-2">
                            <button type="button" disabled={noteSaving} onClick={() => { setEditingNoteId(''); setEditingNoteDraft(''); }} className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600 disabled:opacity-50">Cancel</button>
                            <button type="button" disabled={noteSaving || !String(editingNoteDraft || '').trim()} onClick={() => saveNoteEdit(note.id)} className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{noteSaving ? 'Saving…' : 'Save Note Edit'}</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <LinkifiedText text={note.text} className="text-sm leading-6 text-zinc-800" />
                          <div className="mt-2 flex items-end justify-between gap-3">
                            <div className="min-w-0">
                              <span className="inline-flex select-none items-center rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-2.5 py-1 text-[11px] font-semibold text-zinc-800 shadow-sm">
                                {creatorName}{note.createdAt ? ` • ${formatAttributionTime(note.createdAt)} ${formatShortAttributionDate(note.createdAt)}` : ''}
                              </span>
                              {note.editedAt ? <div className="mt-1 text-[11px] font-semibold text-zinc-500">Edited by {editedName} • {formatAttributionTime(note.editedAt)} {formatShortAttributionDate(note.editedAt)}</div> : null}
                            </div>
                            {canEdit ? <button type="button" onClick={() => { setEditingNoteId(note.id); setEditingNoteDraft(note.text); }} className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-600 transition hover:bg-zinc-50">Edit</button> : null}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
                {!sortedNotes.length ? <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 px-3 py-5 text-center text-xs font-semibold text-zinc-400">No Post-Production Notes yet.</div> : null}
              </div>

              {canEdit ? (
                <div className="mt-4 border-t border-zinc-100 pt-4">
                  <div className="text-xs font-bold text-zinc-600">Add Post-Production Note</div>
                  <textarea
                    value={newNoteDraft}
                    onChange={(e) => setNewNoteDraft(e.target.value)}
                    rows={3}
                    placeholder="Add a new post-production note…"
                    className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 text-zinc-800 outline-none focus:border-[#AEBB9E]"
                  />
                  <div className="mt-2 flex justify-end">
                    <button type="button" disabled={noteSaving || !String(newNoteDraft || '').trim()} onClick={addNote} className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-bold text-white shadow-sm disabled:opacity-50">{noteSaving ? 'Saving…' : 'Add Post-Production Note'}</button>
                  </div>
                </div>
              ) : null}
            </section>

            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              <div className="text-xs text-zinc-500">{record?.updatedBy ? `Last Board status update: ${displayNameFromEmail(record.updatedBy) || record.updatedBy}` : 'No Board status updates yet.'}</div>
              <button type="button" onClick={() => onViewEvent(event)} className="rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-4 py-2 text-sm font-bold text-zinc-900 shadow-sm transition hover:bg-[#DDE8D2]">View Event Details</button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function PostProductionBoard({ events = [], authEmail = '', canEdit = false, isAdmin = false, onViewEvent }) {
  const [recordsByTileId, setRecordsByTileId] = useState({});
  const [notesByEventId, setNotesByEventId] = useState({});
  const [adminControlsById, setAdminControlsById] = useState({});
  const [adminControlsReady, setAdminControlsReady] = useState(false);
  const [recentActivity, setRecentActivity] = useState([]);
  const [activityAvailable, setActivityAvailable] = useState(true);
  const [boardSnapshotReady, setBoardSnapshotReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [selectedBoardTile, setSelectedBoardTile] = useState(null);
  const [savingTileId, setSavingTileId] = useState('');
  const [savingNoteId, setSavingNoteId] = useState('');
  const [savingAdminControlId, setSavingAdminControlId] = useState('');
  const [draggedTileId, setDraggedTileId] = useState('');
  const [dragOverStage, setDragOverStage] = useState('');
  const [linkedEventId, setLinkedEventId] = useState('');
  const [boardPhotographerFilter, setBoardPhotographerFilter] = useState('all');
  const [nowTick, setNowTick] = useState(Date.now());
  const boardColumnsRef = useRef(null);

  const loadBoardRecords = async () => {
    if (!hasSupabaseEnv()) {
      setRecordsByTileId({});
      setNotesByEventId({});
      setAdminControlsById({});
      setAdminControlsReady(false);
      setRecentActivity([]);
      setActivityAvailable(false);
      setBoardSnapshotReady(false);
      setLoading(false);
      setMessage('Supabase is not connected, so The Board cannot be shared yet.');
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      setLoading(false);
      setMessage('Supabase client was not available.');
      return;
    }
    setLoading(true);
    // Board activity is helpful context, but it must never delay the operational Board.
    // Start it alongside the core reads and publish stages/notes/Admin controls as soon
    // as those three authoritative Board sources are complete.
    const activityPromise = supabase
      .from('post_production_activity')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(20);
    const [boardResult, notesResult, adminControlsResult] = await Promise.all([
      supabase.from('post_production_board_photographers').select('*').order('updated_at', { ascending: false }),
      supabase.from('post_production_notes').select('*').order('created_at', { ascending: false }),
      supabase.from('post_production_board_admin_controls').select('*').order('updated_at', { ascending: false })
    ]);

    if (boardResult.error) {
      setMessage(`Could not refresh The Board: ${boardResult.error.message}. The last complete Board snapshot is still being shown.`);
      setLoading(false);
      return;
    }
    if (notesResult.error) {
      setMessage(`Could not refresh Post-Production Notes: ${notesResult.error.message}. The last complete Board snapshot is still being shown.`);
      setLoading(false);
      return;
    }
    if (adminControlsResult.error) {
      setAdminControlsReady(false);
      setMessage(`Could not refresh Board Admin controls: ${adminControlsResult.error.message}. The last complete Board snapshot is still being shown; Hide/Done/Restore controls are paused until a successful reload.`);
      setLoading(false);
      return;
    }

    const nextRecords = {};
    (boardResult.data || []).forEach(row => {
      const record = supabaseRowToPostProductionRecord(row);
      if (record.eventId && record.tileId) nextRecords[record.tileId] = record;
    });

    const nextNotes = {};
    (notesResult.data || []).forEach(row => {
      const note = supabaseRowToPostProductionNote(row);
      if (!note.eventId || !note.text) return;
      if (!nextNotes[note.eventId]) nextNotes[note.eventId] = [];
      nextNotes[note.eventId].push(note);
    });
    Object.keys(nextNotes).forEach(eventId => {
      nextNotes[eventId] = sortPostProductionNotesNewestFirst(nextNotes[eventId]);
    });

    const nextAdminControls = {};
    (adminControlsResult.data || []).forEach(row => {
      const control = supabaseRowToPostProductionAdminControl(row);
      if (control.eventId && control.controlId) nextAdminControls[control.controlId] = control;
    });

    setRecordsByTileId(nextRecords);
    setNotesByEventId(nextNotes);
    setAdminControlsById(nextAdminControls);
    setAdminControlsReady(true);
    setBoardSnapshotReady(true);
    setMessage('');
    setLoading(false);

    const activityResult = await activityPromise;
    if (activityResult.error) {
      setRecentActivity([]);
      setActivityAvailable(false);
      setMessage('Recent Board Activity is unavailable until the v2.13 SQL migration is installed. Board stages and notes are still fully available.');
      return;
    }
    setRecentActivity((activityResult.data || []).map(supabaseRowToPostProductionActivity));
    setActivityAvailable(true);
  };

  useEffect(() => {
    loadBoardRecords();
    const timer = window.setInterval(() => setNowTick(Date.now()), 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const boardColumns = boardColumnsRef.current;
    if (!boardColumns) return undefined;

    const handleBoardColumnWheel = (event) => {
      if (window.innerWidth < 1024 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const target = event.target;
      const scrollColumn = target && typeof target.closest === 'function'
        ? target.closest('[data-board-scroll-column="true"]')
        : null;
      if (!scrollColumn || !boardColumns.contains(scrollColumn)) return;

      event.preventDefault();
      window.scrollBy({ top: event.deltaY, left: 0, behavior: 'auto' });
    };

    boardColumns.addEventListener('wheel', handleBoardColumnWheel, { passive: false });
    return () => boardColumns.removeEventListener('wheel', handleBoardColumnWheel);
  }, []);

  const allBoardTiles = useMemo(() => {
    const today = todayKey();
    return (events || [])
      .filter(event => isPostProductionBoardEligibleEvent(event, today))
      .flatMap(event => getPostProductionPhotographerEntries(event).map(entry => {
        const tileId = postProductionTileId(event.supabaseId, entry.photographerKey);
        return { ...entry, event, eventId: event.supabaseId, tileId };
      }))
      .filter(tile => !tile.firstWorkDate || tile.firstWorkDate <= today)
      .sort((a, b) => String(a.event?.date || '').localeCompare(String(b.event?.date || '')) || String(a.event?.title || '').localeCompare(String(b.event?.title || '')) || a.index - b.index);
  }, [events]);

  const eligibleBoardTiles = useMemo(() => allBoardTiles
    .filter(tile => {
      const eventControl = adminControlsById[postProductionAdminControlId(tile.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY)] || null;
      const tileControl = adminControlsById[postProductionAdminControlId(tile.eventId, tile.photographerKey)] || null;
      if (eventControl?.hiddenAt || eventControl?.deletedAt || tileControl?.completedAt) return false;
      return !isPostProductionRecordHidden(recordsByTileId[tile.tileId], nowTick);
    }), [allBoardTiles, recordsByTileId, adminControlsById, nowTick]);

  const boardPhotographerFilters = useMemo(() => {
    const namesByKey = new Map();
    eligibleBoardTiles.forEach(tile => {
      if (!namesByKey.has(tile.photographerKey)) namesByKey.set(tile.photographerKey, tile.photographerName);
    });
    return Array.from(namesByKey, ([key, name]) => ({ key, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [eligibleBoardTiles]);

  const visibleBoardTiles = useMemo(() => boardPhotographerFilter === 'all'
    ? eligibleBoardTiles
    : eligibleBoardTiles.filter(tile => tile.photographerKey === boardPhotographerFilter),
  [eligibleBoardTiles, boardPhotographerFilter]);

  const hiddenBoardEvents = useMemo(() => {
    const hiddenByEventId = new Map();

    allBoardTiles.forEach(tile => {
      const control = adminControlsById[postProductionAdminControlId(tile.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY)] || null;
      if (!control?.hiddenAt || control?.deletedAt) return;

      const existing = hiddenByEventId.get(tile.eventId);
      if (existing) {
        existing.tiles.push(tile);
        return;
      }

      hiddenByEventId.set(tile.eventId, {
        eventId: tile.eventId,
        event: tile.event,
        hiddenAt: control.hiddenAt,
        hiddenBy: control.hiddenBy,
        tiles: [tile]
      });
    });

    return Array.from(hiddenByEventId.values())
      .map(item => ({
        ...item,
        tiles: [...item.tiles].sort((a, b) => a.index - b.index)
      }))
      .sort((a, b) => String(b.hiddenAt || '').localeCompare(String(a.hiddenAt || '')) || String(a.event?.title || '').localeCompare(String(b.event?.title || '')));
  }, [allBoardTiles, adminControlsById]);

  const tilesByEventId = useMemo(() => {
    const map = {};
    allBoardTiles.forEach(tile => {
      if (!map[tile.eventId]) map[tile.eventId] = [];
      map[tile.eventId].push(tile);
    });
    Object.values(map).forEach(list => list.sort((a, b) => a.index - b.index));
    return map;
  }, [allBoardTiles]);

  const logBoardActivity = async ({ eventId = '', eventTitle = '', photographerKey = '', photographerName = '', actionType = '', actionText = '', fromStage = '', toStage = '' } = {}) => {
    if (!eventId || !actionType || !actionText || !hasSupabaseEnv()) return false;
    const supabase = createClient();
    if (!supabase) return false;
    const { data, error } = await supabase
      .from('post_production_activity')
      .insert({
        event_id: eventId,
        event_title: eventTitle || null,
        photographer_key: photographerKey || null,
        photographer_name: photographerName || null,
        action_type: actionType,
        action_text: actionText,
        from_stage: fromStage || null,
        to_stage: toStage || null,
        actor_email: authEmail || null
      })
      .select()
      .single();

    if (error || !data) {
      console.warn('Board activity log was not saved', error);
      setActivityAvailable(false);
      return false;
    }

    const saved = supabaseRowToPostProductionActivity(data);
    setRecentActivity(current => [saved, ...(current || []).filter(item => item.id !== saved.id)].slice(0, 20));
    setActivityAvailable(true);
    return saved;
  };

  const saveBoardRecord = async (tile, patch = {}) => {
    const event = tile?.event;
    if (!canEdit || !event?.supabaseId || !tile?.photographerKey) return false;
    if (!hasSupabaseEnv()) {
      setMessage('Supabase is not connected. Board changes were not saved.');
      return false;
    }
    const supabase = createClient();
    if (!supabase) {
      setMessage('Supabase client was not available. Board changes were not saved.');
      return false;
    }

    const previous = recordsByTileId[tile.tileId] || null;
    const previousStage = previous?.stage || 'school_events';
    const nextStage = patch.stage || previousStage;
    const stageChanged = nextStage !== previousStage;
    const nowIso = new Date().toISOString();
    const payload = {
      event_id: event.supabaseId,
      photographer_key: tile.photographerKey,
      photographer_name: tile.photographerName,
      stage: nextStage,
      stage_changed_at: stageChanged ? nowIso : (previous?.stageChangedAt || nowIso),
      created_by: previous?.createdBy || authEmail || null,
      updated_by: authEmail || null,
      updated_at: nowIso
    };

    setSavingTileId(tile.tileId);
    const { data, error } = await supabase
      .from('post_production_board_photographers')
      .upsert(payload, { onConflict: 'event_id,photographer_key' })
      .select()
      .single();
    setSavingTileId('');

    if (error || !data) {
      setMessage(`The Board change was not saved: ${error?.message || 'Supabase did not return the saved photographer tile.'}`);
      return false;
    }

    const saved = supabaseRowToPostProductionRecord(data);
    setRecordsByTileId(current => ({ ...current, [saved.tileId]: saved }));
    setMessage('');
    if (stageChanged) {
      await logBoardActivity({
        eventId: event.supabaseId,
        eventTitle: event.title || '',
        photographerKey: tile.photographerKey,
        photographerName: tile.photographerName,
        actionType: 'stage_moved',
        actionText: `${tile.photographerName}: ${event.title || 'Untitled event'} — ${postProductionStageLabel(previousStage)} → ${postProductionStageLabel(nextStage)}`,
        fromStage: previousStage,
        toStage: nextStage
      });
    }
    return saved;
  };

  const moveTile = async (tile, stage) => {
    if (!POST_PRODUCTION_STAGES.some(item => item.key === stage)) return;
    await saveBoardRecord(tile, { stage });
  };

  const savePostProductionAdminControl = async (eventId, photographerKey, patch = {}) => {
    if (!isAdmin || !eventId || !photographerKey) return false;
    if (!hasSupabaseEnv()) {
      setMessage('Supabase is not connected. Board Admin control was not saved.');
      return false;
    }
    const supabase = createClient();
    if (!supabase) {
      setMessage('Supabase client was not available. Board Admin control was not saved.');
      return false;
    }

    const controlId = postProductionAdminControlId(eventId, photographerKey);
    const previous = adminControlsById[controlId] || null;
    const nowIso = new Date().toISOString();
    const payload = {
      event_id: eventId,
      photographer_key: String(photographerKey || '').trim().toLowerCase(),
      hidden_at: patch.hiddenAt !== undefined ? patch.hiddenAt : (previous?.hiddenAt || null),
      hidden_by: patch.hiddenBy !== undefined ? patch.hiddenBy : (previous?.hiddenBy || null),
      completed_at: patch.completedAt !== undefined ? patch.completedAt : (previous?.completedAt || null),
      completed_by: patch.completedBy !== undefined ? patch.completedBy : (previous?.completedBy || null),
      deleted_at: patch.deletedAt !== undefined ? patch.deletedAt : (previous?.deletedAt || null),
      deleted_by: patch.deletedBy !== undefined ? patch.deletedBy : (previous?.deletedBy || null),
      updated_at: nowIso
    };

    setSavingAdminControlId(controlId);
    const { data, error } = await supabase
      .from('post_production_board_admin_controls')
      .upsert(payload, { onConflict: 'event_id,photographer_key' })
      .select()
      .single();
    setSavingAdminControlId('');

    if (error || !data) {
      setAdminControlsReady(false);
      setMessage(`Board Admin control was not saved: ${error?.message || 'Supabase did not return the saved control.'}. Confirm the Board Admin controls migrations through v2.13 have been installed.`);
      return false;
    }

    const saved = supabaseRowToPostProductionAdminControl(data);
    setAdminControlsById(current => ({ ...current, [saved.controlId]: saved }));
    setAdminControlsReady(true);
    setMessage('');
    return saved;
  };

  const hideBoardEvent = async (tile) => {
    if (!isAdmin || !tile?.eventId) return;
    const eventTitle = tile.event?.title || 'this event';
    if (typeof window !== 'undefined' && !window.confirm(`Hide ${eventTitle} from The Board? This hides all photographer tiles for this event, but does not change the Scheduler event or delete Board history.`)) return;
    const saved = await savePostProductionAdminControl(tile.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY, {
      hiddenAt: new Date().toISOString(),
      hiddenBy: authEmail || null
    });
    if (saved) {
      await logBoardActivity({
        eventId: tile.eventId,
        eventTitle,
        actionType: 'event_hidden',
        actionText: `hid ${eventTitle} from The Board`
      });
      if (selectedBoardTile?.eventId === tile.eventId) setSelectedBoardTile(null);
    }
  };

  const restoreHiddenBoardEvent = async (hiddenEvent) => {
    if (!isAdmin || !hiddenEvent?.eventId) return;
    const eventTitle = hiddenEvent.event?.title || 'this event';
    const saved = await savePostProductionAdminControl(hiddenEvent.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY, {
      hiddenAt: null,
      hiddenBy: null
    });
    if (saved) {
      await logBoardActivity({
        eventId: hiddenEvent.eventId,
        eventTitle,
        actionType: 'event_restored',
        actionText: `restored ${eventTitle} to The Board`
      });
    }
  };

  const permanentlyDeleteHiddenBoardEvent = async (hiddenEvent) => {
    if (!isAdmin || !hiddenEvent?.eventId) return;
    const eventTitle = hiddenEvent.event?.title || 'this event';
    if (typeof window !== 'undefined') {
      const firstConfirm = window.confirm(`Permanently remove ${eventTitle} from The Board?\n\nThis does NOT delete the Scheduler event. It removes the event from both the active Board and the Hidden recovery section. Existing Board stage/note records are retained in Supabase for safety, but Scheduler will no longer show this event on The Board.`);
      if (!firstConfirm) return;
      const finalConfirm = window.confirm(`Final confirmation:\n\nPermanently remove ${eventTitle} from The Board?\n\nThis cannot be undone from the Hidden section.`);
      if (!finalConfirm) return;
    }
    const saved = await savePostProductionAdminControl(hiddenEvent.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY, {
      hiddenAt: null,
      hiddenBy: null,
      deletedAt: new Date().toISOString(),
      deletedBy: authEmail || null
    });
    if (saved) {
      await logBoardActivity({
        eventId: hiddenEvent.eventId,
        eventTitle,
        actionType: 'event_deleted_from_board',
        actionText: `permanently removed ${eventTitle} from The Board`
      });
      if (selectedBoardTile?.eventId === hiddenEvent.eventId) setSelectedBoardTile(null);
    }
  };

  const completeBoardTile = async (tile) => {
    if (!isAdmin || !tile?.eventId || !tile?.photographerKey) return;
    const currentStage = recordsByTileId[tile.tileId]?.stage || 'school_events';
    if (currentStage !== 'selling') return;
    if (typeof window !== 'undefined' && !window.confirm(`Mark ${tile.photographerName} done for ${tile.event?.title || 'this event'} and remove this tile from the active Board now? Board history remains stored.`)) return;
    const saved = await savePostProductionAdminControl(tile.eventId, tile.photographerKey, {
      completedAt: new Date().toISOString(),
      completedBy: authEmail || null
    });
    if (saved) {
      await logBoardActivity({
        eventId: tile.eventId,
        eventTitle: tile.event?.title || '',
        photographerKey: tile.photographerKey,
        photographerName: tile.photographerName,
        actionType: 'tile_done',
        actionText: `marked ${tile.photographerName} done for ${tile.event?.title || 'this event'}`
      });
      if (selectedBoardTile?.tileId === tile.tileId) setSelectedBoardTile(null);
    }
  };

  const addPostProductionNote = async (event, text) => {
    const cleanText = String(text || '').trim();
    if (!canEdit || !event?.supabaseId || !cleanText) return false;
    if (!hasSupabaseEnv()) {
      setMessage('Supabase is not connected. Post-Production Note was not saved.');
      return false;
    }
    const supabase = createClient();
    if (!supabase) {
      setMessage('Supabase client was not available. Post-Production Note was not saved.');
      return false;
    }

    setSavingNoteId('new');
    const { data, error } = await supabase
      .from('post_production_notes')
      .insert({
        event_id: event.supabaseId,
        note_text: cleanText,
        created_by: authEmail || null
      })
      .select()
      .single();
    setSavingNoteId('');

    if (error || !data) {
      setMessage(`Post-Production Note was not saved: ${error?.message || 'Supabase did not return the saved note.'}`);
      return false;
    }

    const saved = supabaseRowToPostProductionNote(data);
    setNotesByEventId(current => ({
      ...current,
      [event.supabaseId]: sortPostProductionNotesNewestFirst([saved, ...(current[event.supabaseId] || [])])
    }));
    setMessage('');
    await logBoardActivity({
      eventId: event.supabaseId,
      eventTitle: event.title || '',
      actionType: 'note_added',
      actionText: `added a Post-Production Note to ${event.title || 'this event'}`
    });
    return saved;
  };

  const editPostProductionNote = async (event, noteId, text) => {
    const cleanText = String(text || '').trim();
    if (!canEdit || !event?.supabaseId || !noteId || !cleanText) return false;
    if (!hasSupabaseEnv()) {
      setMessage('Supabase is not connected. Post-Production Note edit was not saved.');
      return false;
    }
    const supabase = createClient();
    if (!supabase) {
      setMessage('Supabase client was not available. Post-Production Note edit was not saved.');
      return false;
    }

    const nowIso = new Date().toISOString();
    setSavingNoteId(noteId);
    const { data, error } = await supabase
      .from('post_production_notes')
      .update({
        note_text: cleanText,
        edited_by: authEmail || null,
        edited_at: nowIso,
        updated_at: nowIso
      })
      .eq('id', noteId)
      .eq('event_id', event.supabaseId)
      .select()
      .single();
    setSavingNoteId('');

    if (error || !data) {
      setMessage(`Post-Production Note edit was not saved: ${error?.message || 'Supabase did not return the updated note.'}`);
      return false;
    }

    const saved = supabaseRowToPostProductionNote(data);
    setNotesByEventId(current => ({
      ...current,
      [event.supabaseId]: sortPostProductionNotesNewestFirst((current[event.supabaseId] || []).map(note => note.id === saved.id ? saved : note))
    }));
    setMessage('');
    await logBoardActivity({
      eventId: event.supabaseId,
      eventTitle: event.title || '',
      actionType: 'note_edited',
      actionText: `edited a Post-Production Note on ${event.title || 'this event'}`
    });
    return saved;
  };

  const onDropStage = async (stage, transferredId = '') => {
    const tileId = transferredId || draggedTileId;
    setDragOverStage('');
    setDraggedTileId('');
    if (!tileId || !canEdit) return;
    const tile = eligibleBoardTiles.find(item => item.tileId === tileId);
    if (!tile) return;
    await moveTile(tile, stage);
  };

  if (!boardSnapshotReady) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col gap-3 rounded-[1.75rem] border border-zinc-200 bg-white/75 p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-black text-zinc-950">The Board</h2>
            <p className="mt-1 max-w-3xl text-sm text-zinc-600">Loading the complete post-production Board before showing tiles, so partial stages never look like the finished Board.</p>
          </div>
          <button type="button" onClick={loadBoardRecords} disabled={loading} className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:opacity-50">{loading ? 'Loading…' : 'Retry Board Load'}</button>
        </div>
        <div className="flex min-h-[280px] items-center justify-center rounded-[1.75rem] border border-zinc-200 bg-white/70 p-8 text-center shadow-sm">
          <div>
            {loading ? <div className="mx-auto h-7 w-7 animate-spin rounded-full border-[3px] border-[#DDE8D2] border-t-zinc-900" /> : null}
            <div className="mt-3 text-sm font-black text-zinc-900">{loading ? 'Loading complete Board…' : 'The Board could not finish loading.'}</div>
            <div className="mt-1 max-w-xl text-xs font-semibold text-zinc-500">{message || 'Existing Board stages, notes, Hide/Done controls, and event data are not being changed while this loads.'}</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-[1.75rem] border border-zinc-200 bg-white/75 p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-black text-zinc-950">The Board</h2>
          <p className="mt-1 max-w-3xl text-sm text-zinc-600">Post-production tracking only. Each photographer gets an independent tile once the shoot date arrives; linked tiles share the same Post-Production Notes and never change the Scheduler event itself.</p>
          <p className="mt-1 text-xs font-semibold text-zinc-500">Board tracking begins September 2, 2026. Deadline: 7 days after each photographer's final shoot day. Selling tiles clear after 4 days; Admins can also Hide irrelevant events or mark Selling work Done.</p>
        </div>
        <div className="flex items-center gap-2">
          <Pill className="border-zinc-200 bg-white text-zinc-700">{eligibleBoardTiles.length} active tiles</Pill>
          <button type="button" onClick={loadBoardRecords} disabled={loading} className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:opacity-50">{loading ? 'Loading…' : 'Reload Board'}</button>
        </div>
      </div>

      {message ? <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">{message}</div> : null}

      <section className="rounded-2xl border border-zinc-200 bg-white/85 px-3 py-2.5 shadow-sm" aria-label="Recent Board activity">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-black uppercase tracking-[0.14em] text-zinc-600"><History size={14} />Recent Board Activity</div>
            <div className="mt-0.5 text-[11px] font-semibold text-zinc-400">Tile owner shown first · latest 20 changes available.</div>
          </div>
          {recentActivity.length > 4 ? <div className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-zinc-400">Scroll for more</div> : null}
        </div>
        {recentActivity.length ? (
          <div className="board-column-scroll mt-2 max-h-[9.5rem] overflow-y-auto rounded-xl border border-zinc-100 bg-zinc-50/60 pr-1 divide-y divide-zinc-100">
            {recentActivity.slice(0, 20).map(item => {
              const owner = String(item.photographerName || '').trim();
              const when = [formatShortAttributionDate(item.createdAt), formatAttributionTime(item.createdAt)].filter(Boolean).join(' ');
              const eventTitle = item.eventTitle || 'Board event';
              const detail = postProductionActivityDetail(item);
              return (
                <div key={item.id} className="grid min-h-[2.35rem] gap-0.5 px-3 py-1.5 text-xs md:grid-cols-[6.5rem_minmax(0,1fr)_auto] md:items-center md:gap-3">
                  <div className={owner ? 'font-black text-zinc-900' : 'text-[10px] font-bold uppercase tracking-wide text-zinc-400'}>{owner || 'Board'}</div>
                  <div className="min-w-0 truncate text-zinc-600">
                    <span className="font-bold text-zinc-800">{eventTitle}</span>
                    {detail ? <span className="text-zinc-500"> · {detail}</span> : null}
                  </div>
                  {when ? <div className="whitespace-nowrap text-[11px] font-semibold text-zinc-400">{when}</div> : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-2 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/50 px-3 py-2 text-center text-xs font-semibold text-zinc-400">
            {activityAvailable ? 'Board activity will appear here as staff make changes.' : 'Run the v2.13 SQL migration to enable shared Board activity history.'}
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-2xl border border-zinc-200 bg-white/85 px-3 py-2 shadow-sm" aria-label="Filter The Board by photographer">
        <span className="mr-1 shrink-0 text-xs font-black text-zinc-600">Photographer:</span>
        <button type="button" aria-pressed={boardPhotographerFilter === 'all'} onClick={() => setBoardPhotographerFilter('all')}
          className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${boardPhotographerFilter === 'all' ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50'}`}>
          Everyone
        </button>
        {boardPhotographerFilters.map(person => (
          <button key={person.key} type="button" aria-pressed={boardPhotographerFilter === person.key} onClick={() => setBoardPhotographerFilter(person.key)}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${boardPhotographerFilter === person.key ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50'}`}>
            {person.name}
          </button>
        ))}
        <span className="ml-auto shrink-0 text-[11px] font-semibold text-zinc-500">{visibleBoardTiles.length} shown</span>
      </div>

      <div className="overflow-x-auto pb-2">
        <div ref={boardColumnsRef} className="grid min-w-[1410px] items-start gap-3 lg:items-stretch" style={{ gridTemplateColumns: 'minmax(255px,1.15fr) minmax(255px,1.15fr) minmax(255px,1.15fr) minmax(235px,1fr) minmax(190px,0.73fr)' }}>
          {POST_PRODUCTION_STAGES.map(stage => {
            const stageTiles = visibleBoardTiles.filter(tile => (recordsByTileId[tile.tileId]?.stage || 'school_events') === stage.key);
            const isSelling = stage.key === 'selling';
            const today = todayKey();
            const sortedStageTiles = isSelling ? stageTiles : sortPostProductionTilesByUrgency(stageTiles, today);
            const stageGroups = isSelling
              ? [{ key: 'selling', tiles: sortedStageTiles }]
              : POST_PRODUCTION_URGENCY_GROUPS.map(group => ({ ...group, tiles: sortedStageTiles.filter(tile => postProductionUrgencyGroup(tile, today) === group.key) })).filter(group => group.tiles.length);
            const isDropTarget = dragOverStage === stage.key;
            return (
              <section
                key={stage.key}
                onDragOver={(e) => { if (canEdit) { e.preventDefault(); setDragOverStage(stage.key); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOverStage(''); }}
                onDrop={(e) => { e.preventDefault(); onDropStage(stage.key, e.dataTransfer.getData('text/plain')); }}
                className={`flex min-h-[560px] flex-col rounded-[1.75rem] border p-2.5 transition sm:p-3 lg:h-[97.5vh] lg:max-h-[1200px] ${isDropTarget ? 'border-zinc-500 bg-zinc-200/65 shadow-soft' : 'border-zinc-200 bg-zinc-100/75'}`}
              >
                <div className="mb-2 flex shrink-0 items-center justify-between gap-2 rounded-2xl bg-white/90 px-3 py-2 shadow-sm">
                  <h3 className="text-sm font-black text-zinc-900">{stage.label}</h3>
                  <Pill className="border-zinc-200 bg-zinc-50 text-zinc-600">{stageTiles.length}</Pill>
                </div>
                <div data-board-scroll-column="true" className="board-column-scroll min-h-0 flex-1 space-y-2 lg:overflow-y-scroll lg:pr-1" aria-label={`${stage.label} work tiles`}>
                  {stageGroups.map(group => (
                    <div key={group.key} className="space-y-1.5">
                      {!isSelling ? (
                        <div className="flex items-center justify-between gap-2 px-1 pt-1" aria-label={`${group.label}: ${group.tiles.length} tiles`}>
                          <span className={`text-[10px] font-black uppercase tracking-wide ${group.color}`}>{group.label}</span>
                          <span className="text-[10px] font-bold text-zinc-500">{group.tiles.length}</span>
                        </div>
                      ) : null}
                      {group.tiles.map(tile => {
                    const event = tile.event;
                    const record = recordsByTileId[tile.tileId] || null;
                    const eventControlId = postProductionAdminControlId(tile.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY);
                    const tileControlId = postProductionAdminControlId(tile.eventId, tile.photographerKey);
                    const isAdminControlSaving = savingAdminControlId === eventControlId || savingAdminControlId === tileControlId;
                    const isSaving = savingTileId === tile.tileId || isAdminControlSaving;
                    const linkedTiles = tilesByEventId[tile.eventId] || [tile];
                    const partners = linkedTiles.filter(item => item.tileId !== tile.tileId);
                    const linked = linkedTiles.length > 1;
                    const relationshipActive = Boolean(linkedEventId);
                    const isRelationshipMatch = linkedEventId === tile.eventId;
                    return (
                      <article
                        key={tile.tileId}
                        draggable={canEdit && !isSaving}
                        onDragStart={(e) => {
                          setDraggedTileId(tile.tileId);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', tile.tileId);
                        }}
                        onDragEnd={() => { setDraggedTileId(''); setDragOverStage(''); }}
                        onMouseEnter={() => { if (linked) setLinkedEventId(tile.eventId); }}
                        onMouseLeave={() => { if (linkedEventId === tile.eventId) setLinkedEventId(''); }}
                        onClick={() => setSelectedBoardTile(tile)}
                        className={`cursor-pointer rounded-xl border bg-white ${isSelling ? 'p-1.5' : 'p-2'} shadow-sm transition hover:-translate-y-0.5 hover:shadow-soft ${canEdit ? 'sm:cursor-grab sm:active:cursor-grabbing' : ''} ${isSaving ? 'opacity-60' : ''} ${isRelationshipMatch ? 'border-zinc-500 ring-2 ring-zinc-300 shadow-md' : 'border-zinc-200'} ${relationshipActive && !isRelationshipMatch ? 'opacity-45' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div title={isSelling ? event.title : undefined} className={`min-w-0 font-black text-zinc-950 ${isSelling ? 'line-clamp-3 text-[11px] leading-[14px]' : 'text-[12px] leading-4'}`}>{event.title}</div>
                          {isAdmin ? (
                            <div className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                draggable={false}
                                disabled={isSaving || !adminControlsReady}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => { e.stopPropagation(); hideBoardEvent(tile); }}
                                className="rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wide text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40"
                                title="Hide this entire event from The Board"
                              >
                                Hide
                              </button>
                              {(record?.stage || 'school_events') === 'selling' ? (
                                <button
                                  type="button"
                                  draggable={false}
                                  disabled={isSaving || !adminControlsReady}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => { e.stopPropagation(); completeBoardTile(tile); }}
                                  className="rounded-md border border-[#AEBB9E] bg-[#DDE8D2]/70 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wide text-zinc-700 transition hover:bg-[#DDE8D2] disabled:opacity-40"
                                  title="Mark this Selling tile done and clear it from the active Board"
                                >
                                  Done
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        {isSelling ? (
                          <div className="mt-0.5 flex items-center justify-between gap-1 text-[9px] font-bold leading-3 text-zinc-500">
                            <span className="min-w-0 truncate text-zinc-700">{tile.photographerName}</span>
                            <span className="shrink-0 text-emerald-700">Completed</span>
                          </div>
                        ) : <>
                        <div className="mt-1 flex min-w-0 items-center gap-1 text-[9px] font-bold leading-3 text-zinc-500">
                          <span className="shrink-0">{postProductionCompactDateLabel(event)}</span>
                          <span className="shrink-0 text-zinc-300">·</span>
                          <span className="min-w-0 truncate text-zinc-700">{tile.photographerName}</span>
                          {linked ? <><span className="shrink-0 text-zinc-300">·</span><span className="shrink-0 text-zinc-600">↔ {tile.index + 1} of {tile.total}</span></> : null}
                        </div>

                        <div className="mt-1 text-[10px] font-black leading-3 text-zinc-600">{postProductionDeadlineLabel(tile, record?.stage || 'school_events')}</div>

                        {partners.length ? <div className="mt-1 border-t border-zinc-100 pt-1 text-[9px] font-semibold leading-3 text-zinc-500">{postProductionLinkedSummary(partners, recordsByTileId)}</div> : null}
                        </>}

                        {isSaving ? <div className="mt-1 text-[9px] font-bold uppercase tracking-wide text-zinc-400">Saving…</div> : null}
                      </article>
                    );
                      })}
                    </div>
                  ))}
                  {!stageTiles.length ? <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/45 px-3 py-8 text-center text-xs font-semibold text-zinc-400">No events</div> : null}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {isAdmin ? (
        <section className="rounded-[1.75rem] border border-zinc-200 bg-white/75 p-4 shadow-sm" aria-label="Hidden Board events">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-black text-zinc-950">Hidden</h3>
              <p className="mt-0.5 text-xs font-semibold text-zinc-500">Admin recovery area. Restoring removes only the Hide flag; each photographer tile keeps its saved Board stage, notes, deadline, and history.</p>
            </div>
            <Pill className="border-zinc-200 bg-zinc-50 text-zinc-600">{hiddenBoardEvents.length} hidden</Pill>
          </div>

          {hiddenBoardEvents.length ? (
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {hiddenBoardEvents.map(hiddenEvent => {
                const controlId = postProductionAdminControlId(hiddenEvent.eventId, POST_PRODUCTION_EVENT_CONTROL_KEY);
                const isSaving = savingAdminControlId === controlId;
                const stageCounts = new Map();
                hiddenEvent.tiles.forEach(tile => {
                  const stage = recordsByTileId[tile.tileId]?.stage || 'school_events';
                  stageCounts.set(stage, (stageCounts.get(stage) || 0) + 1);
                });
                const stageSummary = POST_PRODUCTION_STAGES
                  .filter(stage => stageCounts.has(stage.key))
                  .map(stage => {
                    const count = stageCounts.get(stage.key) || 0;
                    return count > 1 ? `${count} ${stage.label}` : stage.label;
                  })
                  .join(' · ');
                const photographerNames = hiddenEvent.tiles.map(tile => tile.photographerName).filter(Boolean).join(', ');
                const hiddenByName = displayNameFromEmail(hiddenEvent.hiddenBy || '') || hiddenEvent.hiddenBy || 'Admin';
                const hiddenDate = formatShortAttributionDate(hiddenEvent.hiddenAt);
                const hiddenTime = formatAttributionTime(hiddenEvent.hiddenAt);

                return (
                  <article key={hiddenEvent.eventId} className="rounded-2xl border border-zinc-200 bg-zinc-50/80 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-black text-zinc-950">{hiddenEvent.event?.title || 'Untitled event'}</div>
                        <div className="mt-1 text-[11px] font-semibold text-zinc-600">
                          {postProductionCompactDateLabel(hiddenEvent.event)}
                          {photographerNames ? ` · ${photographerNames}` : ''}
                        </div>
                        {stageSummary ? <div className="mt-1 text-[11px] font-bold text-zinc-500">{stageSummary}</div> : null}
                        <div className="mt-1 text-[10px] font-semibold text-zinc-400">
                          Hidden by {hiddenByName}{hiddenDate ? ` · ${hiddenDate}` : ''}{hiddenTime ? ` ${hiddenTime}` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1.5">
                        <button
                          type="button"
                          disabled={isSaving || !adminControlsReady}
                          onClick={() => restoreHiddenBoardEvent(hiddenEvent)}
                          className="rounded-xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-3 py-1.5 text-[10px] font-black uppercase tracking-wide text-zinc-700 transition hover:bg-[#DDE8D2] disabled:opacity-40"
                          title="Restore this event to its saved Board stages"
                        >
                          {isSaving ? 'Saving…' : 'Restore'}
                        </button>
                        <button
                          type="button"
                          disabled={isSaving || !adminControlsReady}
                          onClick={() => permanentlyDeleteHiddenBoardEvent(hiddenEvent)}
                          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[9px] font-black uppercase tracking-wide text-rose-700 transition hover:bg-rose-100 disabled:opacity-40"
                          title="Permanently remove this event from The Board without deleting the Scheduler event"
                        >
                          Permanent Delete
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mt-3 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/60 px-4 py-5 text-center text-xs font-semibold text-zinc-400">No hidden Board events.</div>
          )}
        </section>
      ) : null}

      <PostProductionBoardDetailsModal
        tile={selectedBoardTile}
        record={selectedBoardTile ? recordsByTileId[selectedBoardTile.tileId] : null}
        linkedTiles={selectedBoardTile ? (tilesByEventId[selectedBoardTile.eventId] || [selectedBoardTile]) : []}
        recordsByTileId={recordsByTileId}
        notes={selectedBoardTile ? (notesByEventId[selectedBoardTile.eventId] || []) : []}
        canEdit={canEdit}
        saving={selectedBoardTile ? savingTileId === selectedBoardTile.tileId : false}
        noteSaving={Boolean(savingNoteId)}
        onClose={() => setSelectedBoardTile(null)}
        onMove={moveTile}
        onAddNote={addPostProductionNote}
        onEditNote={editPostProductionNote}
        onViewEvent={(event) => {
          setSelectedBoardTile(null);
          onViewEvent?.(event);
        }}
      />
    </div>
  );
}

const SCHEDULE_LIVE_SESSION_ID = 'main';
const SCHEDULE_LIVE_HOLD_STATUS = 'Shelved! Needs Discussion Later';
const SCHEDULE_LIVE_COMPLETE_STATUS = 'Schedule Live Complete';
const SCHEDULE_LIVE_COMMENTARY_RETENTION_DAYS = 15;

function getCleanScheduleLiveCommentary(commentary = []) {
  const cutoff = Date.now() - SCHEDULE_LIVE_COMMENTARY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return (Array.isArray(commentary) ? commentary : [])
    .filter(entry => {
      const savedAt = entry?.savedAt ? new Date(entry.savedAt).getTime() : 0;
      return savedAt && savedAt >= cutoff;
    })
    .slice(0, 40);
}

function cleanScheduleLiveState(state = {}) {
  return {
    ...state,
    // Normalize older/shared sessions as they are read so Schedule Live's visible
    // week and its rollout card always reference the same Sunday–Saturday range.
    weekStart: getSundayStart(state.weekStart || todayKey()),
    commentary: getCleanScheduleLiveCommentary(state.commentary)
  };
}

function getSundayStart(date = todayKey()) {
  const d = new Date(`${date}T12:00:00`);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function scheduleLiveDefaultState(date = todayKey()) {
  return {
    weekStart: getSundayStart(date),
    showWeekends: false,
    hostEmail: '',
    hostName: '',
    commentary: [],
    activeUsers: {}
  };
}

function getScheduleLiveSessionMonthLabel(weekStart) {
  return monthLabel(monthKey(getSundayStart(weekStart || todayKey())));
}

function getScheduleLiveDays(weekStart, showWeekends) {
  const start = getSundayStart(weekStart || todayKey());
  // With weekends hidden, keep the operational board focused on Monday–Friday
  // even though the shared week itself is Sunday–Saturday.
  if (!showWeekends) return Array.from({ length: 5 }, (_, index) => addDays(start, index + 1));
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

function getScheduleLiveWeekLabel(weekStart, showWeekends) {
  const { start, end } = rolloutWeekBounds(weekStart || todayKey());
  return `${shortDate(start)} – ${shortDate(end)}`;
}

function getScheduleLiveMonthEvents(events, weekStart) {
  const targetMonth = monthKey(weekStart || todayKey());
  return (events || []).filter(event => event && event.active !== false && monthKey(event.date) === targetMonth && isRolloutEvent(event));
}

function scheduleLiveDateMeetsAllStaffingRequirements(event = {}, date = '') {
  if (!scheduleLiveDateMeetsPhotographerRequirement(event, date)) return false;
  const requiredAssistants = getRequiredAssistantCount(event);
  if (event.noAssistant || requiredAssistants <= 0) return true;
  return getScheduleLiveAssistantsForDate(event, date).length >= requiredAssistants;
}

function eventMeetsScheduleLiveCompletionRequirements(event = {}) {
  if (!event || event.status === SCHEDULE_LIVE_HOLD_STATUS) return false;
  const dates = getEventDateKeys(event);
  const eventDates = dates.length ? dates : (event.date ? [event.date] : []);
  // "Scheduling Complete" in Schedule Live tracks the photographer scheduling
  // pass. Assistant staffing remains visible/editable, but does not hold down
  // this percentage because assistants are finalized independently.
  return eventDates.length > 0 && eventDates.every(date => scheduleLiveDateMeetsPhotographerRequirement(event, date));
}

function getScheduleLiveProgress(events, weekStart) {
  const monthEvents = getScheduleLiveMonthEvents(events, weekStart);
  const total = monthEvents.length;
  const assigned = monthEvents.filter(event => eventMeetsScheduleLiveCompletionRequirements(event)).length;
  const pct = total ? Math.round((assigned / total) * 100) : 0;
  return { total, assigned, pct };
}

function getScheduleLiveHistoricalRows(event, events) {
  const key = normalizeSchoolLookupKey(event?.canonicalSchool || event?.title || '');
  if (!key) return [];
  const seen = new Set();
  return (events || [])
    .filter(item => item && item.id !== event.id && item.date && String(item.date).localeCompare(String(event.date || '9999-12-31')) < 0)
    .filter(item => ['Fall Picture Day', 'Spring Picture Day', 'Makeup Day', 'Sports', 'Seniors'].includes(item.type))
    .filter(item => {
      const itemKey = normalizeSchoolLookupKey(item.canonicalSchool || item.title || '');
      return itemKey && (itemKey.includes(key) || key.includes(itemKey));
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .filter(item => {
      const names = getCurrentSchedulePhotographersForWholeEvent(item).join(', ');
      const dedupeKey = `${item.date}|${item.type}|${names}`;
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      return true;
    })
    .slice(0, 4)
    .map(item => ({
      date: item.date,
      title: item.title,
      type: item.type,
      photographers: getCurrentSchedulePhotographersForWholeEvent(item)
    }));
}

function getMakeupSourcePictureDay(event, events) {
  if (event?.type !== 'Makeup Day') return null;
  const key = normalizeSchoolLookupKey(event?.canonicalSchool || event?.title || '');
  const year = String(event?.date || '').slice(0, 4);
  if (!key || !year) return null;
  return (events || [])
    .filter(item => item && item.id !== event.id && String(item.date || '').startsWith(year))
    .filter(item => ['Fall Picture Day', 'Spring Picture Day'].includes(item.type))
    .filter(item => String(item.date || '').localeCompare(String(event.date || '9999-12-31')) <= 0)
    .filter(item => {
      const itemKey = normalizeSchoolLookupKey(item.canonicalSchool || item.title || '');
      return itemKey && (itemKey.includes(key) || key.includes(itemKey));
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0] || null;
}

function ScheduleLiveEventCard({ event, occurrenceDate = '', events, photographers, assistants = [], onClickEvent, onAssignPhotographer, onRemovePhotographer, onAssignAssistant, onRemoveAssistant, onToggleHold, onToggleComplete, onUpdateRequirements, canEdit = true, draggedPhotographer, setDraggedPhotographer }) {
  const [expandedInfo, setExpandedInfo] = useState(false);
  const [expandedHistory, setExpandedHistory] = useState(false);
  const assigned = getScheduleLivePhotographersForDate(event, occurrenceDate);
  const assignedAssistants = getScheduleLiveAssistantsForDate(event, occurrenceDate);
  const requiredPhotographers = getRequiredPhotographerCount(event);
  const requiredAssistants = getRequiredAssistantCount(event);
  const needsMorePhotographers = assigned.length < requiredPhotographers;
  const history = getScheduleLiveHistoricalRows(event, events);
  const makeupSource = getMakeupSourcePictureDay(event, events);
  const makeupPhotographers = uniqueCanonicalPhotographers(makeupSource?.photographers || []);
  const isHeld = event.status === SCHEDULE_LIVE_HOLD_STATUS;
  const isMarkedComplete = event.status === SCHEDULE_LIVE_COMPLETE_STATUS;
  const isAutoComplete = scheduleLiveDateMeetsPhotographerRequirement(event, occurrenceDate) && requiredAssistants >= 0 && !isHeld;
  const isComplete = isMarkedComplete || isAutoComplete;

  const assign = (name) => {
    if (!canEdit || !name) return;
    onAssignPhotographer(event, canonicalPhotographerName(name), occurrenceDate);
  };

  const assignAssistant = (name) => {
    if (!canEdit || !name) return;
    onAssignAssistant?.(event, name, occurrenceDate);
  };

  return (
    <motion.article
      layout
      onDragOver={(e) => { if (canEdit && draggedPhotographer) e.preventDefault(); }}
      onDrop={(e) => { e.preventDefault(); if (draggedPhotographer) assign(draggedPhotographer); setDraggedPhotographer?.(''); }}
      className={`group relative overflow-hidden rounded-2xl border bg-white p-2 text-left shadow-md shadow-zinc-950/10 transition hover:-translate-y-0.5 hover:shadow-xl ${isHeld ? 'border-yellow-300 ring-2 ring-yellow-300/50' : isComplete ? 'border-emerald-200 opacity-60 ring-1 ring-emerald-200/70' : 'border-white/70'}`}
    >
      <div className={`absolute inset-x-0 top-0 h-1 ${TYPE_COLORS[event.type] || 'bg-zinc-200'}`} />
      {isComplete ? <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,transparent_47%,rgba(22,163,74,0.18)_49%,rgba(22,163,74,0.18)_51%,transparent_53%)]" /> : null}
      <div className="pt-1">
        <div className="flex items-start justify-between gap-2">
          <button type="button" title={event.title} onClick={() => onClickEvent(event)} className="min-w-0 flex-1 truncate text-left text-[13px] font-black leading-tight text-zinc-950 hover:underline">{event.title}</button>
          {getEventIrm(event) ? <Pill className="shrink-0 border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-900">IRM {getEventIrm(event)}</Pill> : null}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-500">
          <span>{event.type}</span>
          <span>{getEventTimeLabel(event)}</span>
          
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {assigned.length ? assigned.map((name, index) => (
          <span key={name} className="inline-flex items-center gap-1 rounded-full border border-zinc-300 bg-white px-2 py-1 text-[11px] font-bold text-zinc-800">
            {index === 0 ? `${name}*` : name}
            {canEdit ? <button type="button" onClick={() => onRemovePhotographer(event, name, occurrenceDate)} className="text-zinc-400 hover:text-rose-600">×</button> : null}
          </span>
        )) : null}
        {assignedAssistants.length ? assignedAssistants.map(name => (
          <span key={`assistant-${name}`} className="inline-flex items-center gap-1 rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/70 px-2 py-1 text-[11px] font-bold text-zinc-800">
            Asst: {name}
            {canEdit ? <button type="button" onClick={() => onRemoveAssistant?.(event, name, occurrenceDate)} className="text-zinc-400 hover:text-rose-600">×</button> : null}
          </span>
        )) : null}
        {event.noAssistant || requiredAssistants <= 0 ? (
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-black text-zinc-500">Asst: --</span>
        ) : assignedAssistants.length < requiredAssistants ? (
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-black text-amber-800">Asst: TBD{requiredAssistants - assignedAssistants.length > 1 ? ` ×${requiredAssistants - assignedAssistants.length}` : ''}</span>
        ) : null}
        {needsMorePhotographers ? <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-black text-rose-700">Needs {requiredPhotographers - assigned.length} Photographer{requiredPhotographers - assigned.length === 1 ? '' : 's'}</span> : null}
        {isComplete ? <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-black text-emerald-700">Complete</span> : null}
      </div>

      <div className="mt-2 text-[11px] font-semibold text-zinc-600">
        Need: {getRequirementStatusLabel(event, occurrenceDate)}
      </div>

      {canEdit ? (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <label className="rounded-xl border border-zinc-200 bg-white px-2 py-1">
            <div className="text-[9px] font-black uppercase tracking-wide text-zinc-400">Photogs Required</div>
            <select value={requiredPhotographers} onChange={(e) => onUpdateRequirements?.(event, { requiredPhotographers: Number(e.target.value), requiredAssistants })} className="mt-0.5 w-full bg-transparent text-[11px] font-black text-zinc-800 outline-none">
              {[1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
          <label className="rounded-xl border border-zinc-200 bg-white px-2 py-1">
            <div className="text-[9px] font-black uppercase tracking-wide text-zinc-400">Assts Needed</div>
            <select value={requiredAssistants} onChange={(e) => onUpdateRequirements?.(event, { requiredPhotographers, requiredAssistants: Number(e.target.value) })} className="mt-0.5 w-full bg-transparent text-[11px] font-black text-zinc-800 outline-none">
              {[0,1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
        </div>
      ) : null}

      {canEdit ? (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <select value="" onChange={(e) => { assign(e.target.value); e.target.value = ''; }} className="w-full rounded-xl border border-zinc-200 bg-white px-2 py-1.5 text-xs font-bold text-zinc-800 outline-none ring-[#AEBB9E]/30 focus:ring-4">
            <option value="">Assign photographer...</option>
            {photographers.map(name => <option key={name} value={name}>{canonicalPhotographerName(name)}</option>)}
          </select>
          {requiredAssistants > 0 && !event.noAssistant ? (
            <select value="" onChange={(e) => { assignAssistant(e.target.value); e.target.value = ''; }} className="w-full rounded-xl border border-zinc-200 bg-white px-2 py-1.5 text-xs font-bold text-zinc-800 outline-none ring-[#AEBB9E]/30 focus:ring-4">
              <option value="">Assign assistant...</option>
              {assistants.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          ) : (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs font-bold text-zinc-500">No assistant needed</div>
          )}
        </div>
      ) : null}

      {makeupPhotographers.length ? (
        <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50/80 p-2 text-[11px] text-rose-900">
          <div className="font-black uppercase tracking-wide">Makeup shortcut</div>
          <div className="mt-1">Picture Day crew: {formatPrimaryPhotographerList(makeupPhotographers, '—')}</div>
          {canEdit ? <button type="button" onClick={() => makeupPhotographers.forEach(assign)} className="mt-2 rounded-full bg-rose-600 px-3 py-1 text-[10px] font-black text-white shadow-sm">Use same</button> : null}
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" onClick={() => setExpandedHistory(prev => !prev)} className="rounded-full border border-zinc-200 bg-white px-2 py-1 text-[10px] font-bold text-zinc-700">Past</button>
        <button type="button" onClick={() => setExpandedInfo(prev => !prev)} className="rounded-full border border-zinc-200 bg-white px-2 py-1 text-[10px] font-bold text-zinc-700">Info</button>
        {canEdit ? <button type="button" onClick={() => onToggleHold(event)} className={`rounded-full border px-2 py-1 text-[10px] font-black ${isHeld ? 'border-yellow-300 bg-yellow-200 text-yellow-950' : 'border-yellow-300 bg-yellow-100 text-yellow-950'}`}>{isHeld ? 'Return' : 'Shelve'}</button> : null}
        {canEdit ? <button type="button" onClick={() => onToggleComplete?.(event)} className={`rounded-full border px-2 py-1 text-[10px] font-black ${isMarkedComplete ? 'border-emerald-300 bg-emerald-100 text-emerald-900' : 'border-emerald-200 bg-white text-emerald-700'}`}>{isMarkedComplete ? 'Reopen' : 'Done'}</button> : null}
      </div>

      <AnimatePresence>
        {expandedHistory ? (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-2 overflow-hidden rounded-xl border border-zinc-200 bg-white/80 p-2 text-[11px] text-zinc-700">
            {history.length ? history.map(row => <div key={`${row.date}-${row.title}`} className="py-0.5"><span className="font-black">{row.date ? shortDate(row.date) : 'Past'}</span>{row.type ? <span className="text-zinc-400"> · {row.type}</span> : null} — {row.photographers.length ? formatPrimaryPhotographerList(row.photographers, '', row.type) : 'No photographer listed'}</div>) : <div className="text-zinc-500">No past photographer history found.</div>}
          </motion.div>
        ) : null}
        {expandedInfo ? (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-2 overflow-hidden rounded-xl border border-zinc-200 bg-white/80 p-2 text-[11px] leading-5 text-zinc-700">
            {event.notes ? <PictureDayNoteGroups attribution={event.noteAttribution} notes={event.notes} eventDate={event.date} includeHistory={false} compact plainNote={<LinkifiedText text={event.notes} />} /> : <div className="text-zinc-500">No Picture Day Info entered.</div>}
            {stripInternalEventMeta(event.history) ? <div className="mt-2 border-t border-zinc-100 pt-2 text-zinc-500"><LinkifiedText text={stripInternalEventMeta(event.history)} /></div> : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.article>
  );
}

function ScheduleLiveView({ events, photographers, assistants = [], onClickEvent, onSchedule, onAddEvent, authEmail, isAdminUser, canEdit = true, rolloutCapacityOverrides = {} }) {
  const [liveState, setLiveState] = useState(() => scheduleLiveDefaultState(todayKey()));
  const [statusMessage, setStatusMessage] = useState('');
  const [commentText, setCommentText] = useState('');
  const [draggedPhotographer, setDraggedPhotographer] = useState('');
  const [selectedPhotographer, setSelectedPhotographer] = useState('');
  const [operationalEvents, setOperationalEvents] = useState(() => events || []);
  const liveStateRef = useRef(liveState);
  const realtimeEventGenerationRef = useRef(new Map());

  useEffect(() => {
    // Never wholesale-replace the live board from a parent refresh. During a
    // multi-user session that can temporarily erase newer realtime state while
    // an older full-event read is finishing. Merge only incoming rows that are
    // new or at least as recent as the copy already visible in Schedule Live.
    setOperationalEvents(prev => {
      const current = prev || [];
      const incoming = events || [];
      if (!current.length) return incoming;
      const next = [...current];
      incoming.forEach(event => {
        if (!event) return;
        const matchIndex = next.findIndex(item =>
          item && (
            (event.supabaseId && item.supabaseId === event.supabaseId) ||
            item.id === event.id
          )
        );
        if (matchIndex < 0) {
          next.push(event);
          return;
        }
        const existing = next[matchIndex];
        const incomingTime = new Date(event.updatedAt || event.createdAt || 0).getTime() || 0;
        const existingTime = new Date(existing?.updatedAt || existing?.createdAt || 0).getTime() || 0;
        if (!existingTime || !incomingTime || incomingTime >= existingTime) next[matchIndex] = event;
      });
      return next.sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')));
    });
  }, [events]);

  useEffect(() => {
    liveStateRef.current = liveState;
  }, [liveState]);

  const currentUserName = displayNameFromEmail(authEmail || '');
  const isHost = liveState.hostEmail && authEmail && liveState.hostEmail === authEmail;
  // Schedule Live is a collaborative operational workspace. Admins and
  // photographers receive the same in-room controls; broader Admin permissions
  // elsewhere in the app remain unchanged.
  const canHost = canEdit;
  const canControlWeek = canEdit;

  const saveLiveState = async (updater) => {
    const baseState = liveStateRef.current || liveState;
    const rawNext = typeof updater === 'function' ? updater(baseState) : { ...baseState, ...updater };
    const next = cleanScheduleLiveState(rawNext);
    const activeUsers = {
      ...(next.activeUsers || {}),
      ...(authEmail ? { [authEmail]: { name: currentUserName, email: authEmail, seenAt: new Date().toISOString() } } : {})
    };
    const cleanNext = { ...next, activeUsers };
    liveStateRef.current = cleanNext;
    setLiveState(cleanNext);

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStatusMessage('Schedule Live is running locally because Supabase is not connected.');
      return cleanNext;
    }

    const { error } = await supabase
      .from('schedule_live_sessions')
      .upsert({ id: SCHEDULE_LIVE_SESSION_ID, data: cleanNext, updated_at: new Date().toISOString() }, { onConflict: 'id' });

    if (error) {
      setStatusMessage(`Schedule Live shared session needs setup: ${error.message}. Assignments still save to events.`);
    } else {
      setStatusMessage('Schedule Live session synced.');
    }
    return cleanNext;
  };

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();

    async function loadSession() {
      if (!hasSupabaseEnv() || !supabase) return;
      const { data, error } = await supabase
        .from('schedule_live_sessions')
        .select('data')
        .eq('id', SCHEDULE_LIVE_SESSION_ID)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        setStatusMessage(`Run the Schedule Live SQL setup to share host/commentary: ${error.message}`);
        return;
      }
      if (data?.data) { const incoming = cleanScheduleLiveState({ ...scheduleLiveDefaultState(todayKey()), ...data.data }); liveStateRef.current = incoming; setLiveState(incoming); }
      else await saveLiveState(scheduleLiveDefaultState(todayKey()));
    }

    loadSession();

    const syncChangedEventIntoScheduleLive = async (payload) => {
      if (cancelled || !supabase) return;
      const eventId = payload?.new?.id || payload?.old?.id;
      if (!eventId) {
        // A malformed notification should not trigger a whole-board reload.
        // Keeping the current board intact is safer; the next valid event
        // notification or manual refresh will reconcile it.
        console.warn('Schedule Live realtime event notification had no event id', payload);
        return;
      }

      const currentGeneration = (realtimeEventGenerationRef.current.get(eventId) || 0) + 1;
      realtimeEventGenerationRef.current.set(eventId, currentGeneration);

      // Re-read only the committed event that changed. Multiple users can edit
      // rapidly without launching overlapping full-calendar reloads.
      const { data, error } = await supabase
        .from('events')
        .select('*')
        .eq('id', eventId)
        .maybeSingle();

      if (cancelled) return;
      // If a newer notification for this same event arrived while this request
      // was in flight, ignore this older response.
      if (realtimeEventGenerationRef.current.get(eventId) !== currentGeneration) return;

      if (error) {
        console.warn('Schedule Live realtime event readback failed', error);
        setStatusMessage('A live event update could not be read back. The saved schedule is safe; refresh only if this tile stops updating.');
        return;
      }

      setOperationalEvents(prev => {
        const current = prev || [];
        if (!data || data.active === false) {
          return current.filter(item => item?.supabaseId !== eventId && item?.id !== eventId);
        }

        const incoming = supabaseRowToEvent(data);
        const matchIndex = current.findIndex(item => item?.supabaseId === eventId || item?.id === eventId);
        if (matchIndex < 0) {
          return [...current, incoming].sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')));
        }

        const existing = current[matchIndex];
        const incomingTime = new Date(incoming?.updatedAt || incoming?.createdAt || 0).getTime() || 0;
        const existingTime = new Date(existing?.updatedAt || existing?.createdAt || 0).getTime() || 0;
        if (existingTime && incomingTime && incomingTime < existingTime) return current;

        return current.map((item, index) => index === matchIndex ? incoming : item);
      });
    };

    const channel = hasSupabaseEnv() && supabase
      ? supabase.channel('schedule-live-room')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'schedule_live_sessions', filter: `id=eq.${SCHEDULE_LIVE_SESSION_ID}` }, payload => {
          const nextData = payload?.new?.data;
          if (nextData && !cancelled) { const incoming = cleanScheduleLiveState({ ...scheduleLiveDefaultState(todayKey()), ...nextData }); liveStateRef.current = incoming; setLiveState(incoming); }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, payload => {
          void syncChangedEventIntoScheduleLive(payload);
        })
        .subscribe((status, error) => {
          if (error) console.warn('Schedule Live realtime subscription error', error);
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setStatusMessage('Schedule Live realtime connection was interrupted. Saved changes are safe; refresh if another screen stops updating.');
          }
        })
      : null;

    const heartbeat = window.setInterval(() => {
      saveLiveState(prev => ({ ...prev }));
    }, 60000);

    return () => {
      cancelled = true;
      window.clearInterval(heartbeat);
      if (channel && supabase) supabase.removeChannel(channel);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authEmail]);

  const days = getScheduleLiveDays(liveState.weekStart, liveState.showWeekends);
  const weekEnd = days[days.length - 1];
  const weekEvents = (operationalEvents || []).filter(event => event && event.date <= weekEnd && (event.endDate || event.date) >= days[0] && isRolloutEvent(event));
  const { start: rolloutWeekStart, end: rolloutWeekEnd } = rolloutWeekBounds(liveState.weekStart);
  const rolloutWeekDays = Array.from({ length: 7 }, (_, index) => addDays(rolloutWeekStart, index));
  const rolloutWeekEvents = (operationalEvents || []).filter(event => event && event.date <= rolloutWeekEnd && (event.endDate || event.date) >= rolloutWeekStart && isRolloutEvent(event));
  // Availability context is intentionally Schedule-Live-only. These internal
  // events are shown above production cards so schedulers can see conflicts,
  // but they remain excluded from rollouts and Scheduling Complete.
  const scheduleLiveAvailabilityTypes = new Set(['Time Off', 'Personal Appointment', 'Call or Meeting']);
  const availabilityEvents = (operationalEvents || []).filter(event => event && event.active !== false && event.date <= weekEnd && (event.endDate || event.date) >= days[0] && scheduleLiveAvailabilityTypes.has(event.type));
  // Count each occurrence/day and use its actual per-day staffing assignment.
  // This makes multi-day events and live assignment changes reflect immediately.
  const weeklyRollouts = rolloutWeekDays.reduce((total, dateKey) => total + getRolloutCountForDate(rolloutWeekEvents, dateKey), 0);
  const weeklyCapacity = getWeeklyRolloutCapacity(rolloutWeekStart, rolloutCapacityOverrides);
  const capacity = getCapacityTone(weeklyRollouts, weeklyCapacity);
  const pct = Math.min(100, Math.round((weeklyRollouts / weeklyCapacity) * 100));
  const progress = getScheduleLiveProgress(operationalEvents, liveState.weekStart);
  const activeUsers = Object.values(liveState.activeUsers || {})
    .filter(user => user?.seenAt && Date.now() - new Date(user.seenAt).getTime() < 120000)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const countsByPhotographer = photographers.reduce((map, name) => {
    map[canonicalPhotographerName(name)] = 0;
    return map;
  }, {});
  rolloutWeekDays.forEach(dateKey => {
    rolloutWeekEvents.filter(event => isDateInEventRange(event, dateKey)).forEach(event => {
      getScheduleLivePhotographersForDate(event, dateKey).forEach(name => {
        const canonical = canonicalPhotographerName(name);
        countsByPhotographer[canonical] = (countsByPhotographer[canonical] || 0) + 1;
      });
    });
  });

  const saveEventOptimistically = async (previousEvent, nextEvent) => {
    const matches = item => item && (item.supabaseId === previousEvent.supabaseId || item.id === previousEvent.id);
    setOperationalEvents(prev => (prev || []).map(item => matches(item) ? nextEvent : item));
    setStatusMessage('Saving Schedule Live change…');
    const saved = await onSchedule(nextEvent, previousEvent);
    if (!saved) {
      setOperationalEvents(prev => (prev || []).map(item => matches(item) ? previousEvent : item));
      setStatusMessage('That change could not be saved. It was rolled back—please check your login or permissions and try again.');
      return false;
    }
    setOperationalEvents(prev => (prev || []).map(item => matches(item) ? saved : item));
    setStatusMessage('Schedule Live change saved.');
    return saved;
  };

  const changeWeek = (delta) => {
    if (!canControlWeek) return;
    saveLiveState(prev => ({ ...prev, weekStart: addDays(getSundayStart(prev.weekStart), delta * 7) }));
  };

  const assignPhotographer = async (event, photographer, occurrenceDate = '') => {
    if (!canEdit || !photographer) return;
    const cleanName = canonicalPhotographerName(photographer);
    let nextEvent;
    if (occurrenceDate && isMultiDayScheduleEvent(event)) {
      const currentForDay = getScheduleLivePhotographersForDate(event, occurrenceDate);
      const nextPhotographers = Array.from(new Set([...currentForDay, cleanName]));
      nextEvent = setScheduleLiveAssignmentForDate(event, occurrenceDate, { photographers: nextPhotographers, assistants: getScheduleLiveAssistantsForDate(event, occurrenceDate) });
    } else {
      const nextPhotographers = Array.from(new Set([...uniqueCanonicalPhotographers(event.photographers || []), cleanName]));
      nextEvent = { ...event, photographers: nextPhotographers };
    }
    await saveEventOptimistically(event, { ...nextEvent, status: scheduleLiveDateMeetsPhotographerRequirement(nextEvent, occurrenceDate) ? 'Scheduled' : 'Needs Photographers Assigned' });
    setSelectedPhotographer('');
  };

  const removePhotographer = async (event, photographer, occurrenceDate = '') => {
    if (!canEdit) return;
    let nextEvent;
    if (occurrenceDate && isMultiDayScheduleEvent(event)) {
      const nextPhotographers = getScheduleLivePhotographersForDate(event, occurrenceDate).filter(name => name !== canonicalPhotographerName(photographer));
      nextEvent = setScheduleLiveAssignmentForDate(event, occurrenceDate, { photographers: nextPhotographers, assistants: getScheduleLiveAssistantsForDate(event, occurrenceDate) });
    } else {
      const nextPhotographers = uniqueCanonicalPhotographers(event.photographers || []).filter(name => name !== canonicalPhotographerName(photographer));
      nextEvent = { ...event, photographers: nextPhotographers };
    }
    await saveEventOptimistically(event, { ...nextEvent, status: scheduleLiveDateMeetsPhotographerRequirement(nextEvent, occurrenceDate) ? 'Scheduled' : 'Needs Photographers Assigned' });
  };

  const assignAssistant = async (event, assistant, occurrenceDate = '') => {
    if (!canEdit || !assistant) return;
    if (occurrenceDate && isMultiDayScheduleEvent(event)) {
      const nextAssistants = Array.from(new Set([...getScheduleLiveAssistantsForDate(event, occurrenceDate), assistant]));
      await saveEventOptimistically(event, setScheduleLiveAssignmentForDate(event, occurrenceDate, { photographers: getScheduleLivePhotographersForDate(event, occurrenceDate), assistants: nextAssistants }));
      return;
    }
    const nextAssistants = Array.from(new Set([...(event.assistants || []).filter(Boolean), assistant]));
    await saveEventOptimistically(event, { ...event, assistants: nextAssistants });
  };

  const removeAssistant = async (event, assistant, occurrenceDate = '') => {
    if (!canEdit) return;
    if (occurrenceDate && isMultiDayScheduleEvent(event)) {
      const nextAssistants = getScheduleLiveAssistantsForDate(event, occurrenceDate).filter(name => name !== assistant);
      await saveEventOptimistically(event, setScheduleLiveAssignmentForDate(event, occurrenceDate, { photographers: getScheduleLivePhotographersForDate(event, occurrenceDate), assistants: nextAssistants }));
      return;
    }
    const nextAssistants = (event.assistants || []).filter(name => name !== assistant);
    await saveEventOptimistically(event, { ...event, assistants: nextAssistants });
  };

  const updateRequirements = async (event, counts = {}) => {
    if (!canEdit) return;
    const requiredPhotographers = Math.max(1, Math.min(6, Number(counts.requiredPhotographers ?? getRequiredPhotographerCount(event)) || 1));
    const requiredAssistants = Math.max(0, Math.min(6, Number(counts.requiredAssistants ?? getRequiredAssistantCount(event)) || 0));
    const nextEvent = { ...event, requiredPhotographers, requiredAssistants, noAssistant: requiredAssistants === 0 };
    await saveEventOptimistically(event, { ...nextEvent, status: eventMeetsPerDayPhotographerRequirement(nextEvent) ? 'Scheduled' : 'Needs Photographers Assigned' });
  };

  const toggleHold = async (event) => {
    if (!canEdit) return;
    const isHeld = event.status === SCHEDULE_LIVE_HOLD_STATUS;
    await saveEventOptimistically(event, { ...event, status: isHeld ? (eventMeetsPerDayPhotographerRequirement(event) ? 'Scheduled' : 'Needs Photographers Assigned') : SCHEDULE_LIVE_HOLD_STATUS });
  };

  const toggleComplete = async (event) => {
    if (!canEdit) return;
    const isComplete = event.status === SCHEDULE_LIVE_COMPLETE_STATUS;
    await saveEventOptimistically(event, { ...event, status: isComplete ? (eventMeetsPerDayPhotographerRequirement(event) ? 'Scheduled' : 'Needs Photographers Assigned') : SCHEDULE_LIVE_COMPLETE_STATUS });
  };

  const addCommentary = async () => {
    const body = commentText.trim();
    if (!body) return;
    const entry = { id: `comment-${Date.now()}`, name: currentUserName, email: authEmail || '', text: body, savedAt: new Date().toISOString() };
    setCommentText('');
    await saveLiveState(prev => ({ ...prev, commentary: [entry, ...getCleanScheduleLiveCommentary(prev.commentary)].slice(0, 40) }));
  };

  const clearCommentary = async () => {
    if (!isHost) return;
    const ok = window.confirm('Clear all commentary messages?\n\nThis cannot be undone.');
    if (!ok) return;
    await saveLiveState(prev => ({ ...prev, commentary: [] }));
  };

  return (
    <>
      <div className="space-y-3 sm:hidden">
        <section className="rounded-[2rem] border border-zinc-800 bg-zinc-950 p-4 text-white shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-black uppercase tracking-[0.2em] text-red-300">🔴 Schedule Live!</div>
              <h2 className="mt-1 text-xl font-black">{getScheduleLiveSessionMonthLabel(liveState.weekStart)}</h2>
              <p className="mt-0.5 text-xs font-semibold text-white/60">Week of {getScheduleLiveWeekLabel(liveState.weekStart, liveState.showWeekends)}</p>
            </div>
            <div className={`rounded-2xl border px-3 py-2 text-right ${capacity.className} bg-white text-zinc-900`}>
              <div className="text-[10px] font-black uppercase opacity-70">Rollouts</div>
              <div className="text-lg font-black">{weeklyRollouts}/{weeklyCapacity}</div>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/10 p-2">
            <button type="button" disabled={!canControlWeek} onClick={() => changeWeek(-1)} className="rounded-full border border-white/15 bg-white/10 p-2 text-white disabled:opacity-40"><ChevronLeft size={18} /></button>
            <span className="text-center text-xs font-black text-white/80">{getScheduleLiveWeekLabel(liveState.weekStart, liveState.showWeekends)}</span>
            <button type="button" disabled={!canControlWeek} onClick={() => changeWeek(1)} className="rounded-full border border-white/15 bg-white/10 p-2 text-white disabled:opacity-40"><ChevronRight size={18} /></button>
            {canEdit ? <button type="button" onClick={() => onAddEvent?.(liveState.weekStart)} className="rounded-full border border-emerald-200 bg-white px-3 py-2 text-xs font-black text-zinc-950 shadow-sm">+ Add Event</button> : null}
          </div>
        </section>

        {days.map(date => {
          const dayEvents = weekEvents.filter(event => isDateInEventRange(event, date)).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
          const dayAvailability = availabilityEvents.filter(event => isDateInEventRange(event, date)).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
          return (
            <section key={`mobile-live-${date}`} className="rounded-[1.5rem] border border-zinc-200 bg-white/80 p-3 shadow-sm">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-black text-zinc-950">{new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</div>
                  {getHolidayLabels(date).length ? <div className="mt-0.5 text-[10px] font-semibold italic text-zinc-500">{getHolidayLabels(date).join(', ')}</div> : null}
                </div>
                <span className="rounded-full bg-zinc-100 px-2 py-1 text-[10px] font-black text-zinc-600">{dayEvents.length}</span>
              </div>
              {dayAvailability.length ? (
                <div className="mb-2">
                  <div className="mb-1 text-[9px] font-black uppercase tracking-wide text-zinc-400">Availability</div>
                  <div className="flex flex-wrap gap-1">
                    {dayAvailability.map(event => (
                      <button key={`mobile-availability-${event.id}-${date}`} type="button" onClick={() => onClickEvent(event)} className={`max-w-full rounded-full border px-2 py-1 text-left text-[9px] font-black leading-tight shadow-sm ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-700 border-zinc-200'}`} title={`${event.title}${getEventTimeLabel(event) ? ` • ${getEventTimeLabel(event)}` : ''}`}>
                        <span className="block max-w-full truncate">{event.title}{getEventTimeLabel(event) ? ` · ${getEventTimeLabel(event)}` : ''}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="space-y-2">
                {dayEvents.length ? dayEvents.map(event => (
                  <button key={`${event.id}-${date}`} type="button" onClick={() => onClickEvent(event)} className={`w-full rounded-2xl border p-3 text-left shadow-sm ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}`}>
                    <div className="truncate text-sm font-black">{event.title}</div>
                    <div className="mt-1 text-xs font-semibold opacity-75">{getEventTimeLabel(event)}</div>
                    <div className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
                      <div><span className="font-black">Photogs:</span> {formatPrimaryPhotographerList(getScheduleLivePhotographersForDate(event, date), 'Unassigned', event)}</div>
                      <div><span className="font-black">Assistants:</span> {formatAssistantAssignmentForDate(event, date)}</div>
                    </div>
                  </button>
                )) : <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/70 p-4 text-center text-sm text-zinc-500">No events this day.</div>}
              </div>
            </section>
          );
        })}
        {statusMessage ? <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3 text-xs font-semibold text-zinc-500">{statusMessage}</div> : null}
      </div>

      <div className="schedule-live-stage hidden overflow-hidden rounded-[2rem] border border-[#AEBB9E]/35 bg-gradient-to-br from-[#000604] via-[#00120c] to-[#031b13] p-3 text-white shadow-2xl sm:block">
      <style jsx global>{`
        @keyframes scheduleLiveShimmer {
          0% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes scheduleLivePulse {
          0%, 100% { box-shadow: 0 0 16px rgba(239, 68, 68, 0.38), 0 0 0 rgba(239, 68, 68, 0.20); transform: scale(1); }
          50% { box-shadow: 0 0 32px rgba(239, 68, 68, 0.70), 0 0 18px rgba(248, 113, 113, 0.35); transform: scale(1.035); }
        }
        @keyframes scheduleLiveGlow {
          0%, 100% { box-shadow: 0 0 18px rgba(255, 255, 255, 0.08), 0 0 20px rgba(255, 214, 10, 0.08); }
          50% { box-shadow: 0 0 26px rgba(255, 255, 255, 0.13), 0 0 30px rgba(255, 214, 10, 0.18); }
        }
        @keyframes scheduleLiveCommentIn {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes scheduleLivePresencePulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.40); }
          50% { box-shadow: 0 0 0 5px rgba(52, 211, 153, 0.00); }
        }
        .schedule-live-stage {
          background-size: 230% 230%;
          animation: scheduleLiveShimmer 18s ease-in-out infinite;
          position: relative;
        }
        .schedule-live-stage::before {
          content: '';
          position: absolute;
          inset: 0;
          pointer-events: none;
          background: radial-gradient(circle at 18% 12%, rgba(255, 214, 10, 0.12), transparent 24%), radial-gradient(circle at 88% 18%, rgba(239, 68, 68, 0.12), transparent 22%), radial-gradient(circle at 50% 105%, rgba(16, 185, 129, 0.12), transparent 32%);
        }
        .schedule-live-live-badge { animation: scheduleLivePulse 2.1s ease-in-out infinite; }
        .schedule-live-premium-glow { animation: scheduleLiveGlow 4.2s ease-in-out infinite; }
        .schedule-live-comment-card { animation: scheduleLiveCommentIn 260ms ease-out both; }
        .schedule-live-presence-dot { animation: scheduleLivePresencePulse 2.2s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .schedule-live-stage, .schedule-live-live-badge, .schedule-live-premium-glow, .schedule-live-comment-card, .schedule-live-presence-dot { animation: none !important; }
        }
      `}</style>
      <div className="relative rounded-[1.65rem] border border-white/10 bg-white/[0.08] p-4 shadow-inner backdrop-blur">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <div className="schedule-live-live-badge inline-flex items-center gap-2 rounded-full border border-red-200/70 bg-red-500/30 px-3 py-1 text-xs font-black uppercase tracking-[0.22em] text-red-50 shadow-[0_0_26px_rgba(239,68,68,0.45)]"><span className="animate-pulse">🔴</span> Schedule Live!</div>
            <h2 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">{getScheduleLiveSessionMonthLabel(liveState.weekStart)} Scheduling Session</h2>
            <p className="mt-1 text-sm font-semibold text-red-100/80">Week of {getScheduleLiveWeekLabel(liveState.weekStart, liveState.showWeekends)}</p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs font-bold text-white/80">
              <span className="rounded-full border border-white/15 bg-white/10 px-3 py-1">Host: {liveState.hostName || 'None yet'}</span>
              <span className="rounded-full border border-white/15 bg-white/10 px-3 py-1">Production schedule</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {(activeUsers.length ? activeUsers : [{ name: currentUserName || 'You', email: authEmail || 'local', seenAt: new Date().toISOString() }]).map(user => {
                  const hostMatch = liveState.hostEmail && user.email && String(user.email).toLowerCase() === String(liveState.hostEmail).toLowerCase();
                  return (
                    <span key={user.email || user.name} className="inline-flex items-center gap-1 rounded-full border border-emerald-200/25 bg-emerald-300/10 px-2.5 py-1 text-[11px] font-black text-emerald-50">
                      <span className="schedule-live-presence-dot h-2 w-2 rounded-full bg-emerald-300" />
                      {user.name || displayNameFromEmail(user.email || '') || 'User'}{hostMatch ? ' 👑' : ''}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="hidden gap-3 sm:grid sm:grid-cols-3 xl:min-w-[760px]">
            <div className={`schedule-live-premium-glow rounded-[1.5rem] border p-4 ${capacity.className} bg-white text-zinc-900`}>
              <div className="text-xs font-black uppercase tracking-wide opacity-70">Weekly Rollouts</div>
              <div className="mt-1 text-3xl font-black">{weeklyRollouts} / {weeklyCapacity}</div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-200"><div className={`h-full rounded-full ${capacity.barClassName}`} style={{ width: `${pct}%` }} /></div>
              <div className="mt-2 text-xs font-black">{weeklyCapacity - weeklyRollouts >= 0 ? `${weeklyCapacity - weeklyRollouts} remaining` : `${weeklyRollouts - weeklyCapacity} over capacity`} · {capacity.label}</div>
              <div className="mt-3 border-t border-zinc-200/70 pt-2">
                <div className="mb-1 text-[10px] font-black uppercase tracking-wide opacity-60">Weekly Rollouts</div>
                <div className="flex flex-wrap gap-1.5">
                  {photographers.map(name => {
                    const canonical = canonicalPhotographerName(name);
                    const count = countsByPhotographer[canonical] || 0;
                    const selected = selectedPhotographer === canonical;
                    return <button key={canonical} type="button" draggable={canEdit} onDragStart={() => setDraggedPhotographer(canonical)} onDragEnd={() => setDraggedPhotographer('')} onClick={() => setSelectedPhotographer(selected ? '' : canonical)} className={`rounded-full border px-2.5 py-1 text-[11px] font-black transition ${selected ? 'border-red-500 bg-red-500 text-white shadow-sm' : 'border-zinc-200 bg-white text-zinc-800 hover:border-[#AEBB9E] hover:bg-[#DDE8D2]'}`}>
                      {canonical} <span className="tabular-nums">{count}</span>
                    </button>;
                  })}
                </div>
              </div>
            </div>
            <div className="schedule-live-premium-glow rounded-[1.5rem] border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
              <div className="text-xs font-black uppercase tracking-wide opacity-70">Photographer Scheduling Complete</div>
              <div className="mt-1 text-3xl font-black">{progress.pct}%</div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-emerald-100"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${progress.pct}%` }} /></div>
              <div className="mt-2 text-xs font-black">{progress.assigned} of {progress.total} {monthLabel(monthKey(liveState.weekStart))} events photographer-ready</div>
            </div>
            <div className="schedule-live-premium-glow rounded-[1.5rem] border border-white/15 bg-white/10 p-4">
              <div className="text-xs font-black uppercase tracking-wide text-white/60">Host Controls</div>
              {canHost ? (
                <div className="mt-2 flex flex-col gap-2">
                  <button type="button" onClick={() => saveLiveState(prev => ({ ...prev, hostEmail: authEmail || '', hostName: currentUserName }))} className="rounded-2xl bg-red-500 px-3 py-2 text-sm font-black text-white shadow-lg shadow-red-950/30">{isHost ? 'Refresh Host' : 'Become Host'}</button>
                  {isHost ? <button type="button" onClick={() => saveLiveState(prev => ({ ...prev, hostEmail: '', hostName: '' }))} className="rounded-2xl border border-white/20 bg-white/10 px-3 py-2 text-sm font-black text-white">Release Host</button> : null}
                  {isHost ? <button type="button" onClick={clearCommentary} className="rounded-2xl border border-red-200/35 bg-red-950/35 px-3 py-2 text-sm font-black text-red-100 hover:bg-red-600 hover:text-white">🗑 Clear Commentary</button> : null}
                </div>
              ) : <div className="mt-2 text-sm font-semibold text-white/70">Admins control the shared week.</div>}
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:hidden">
          <div className={`rounded-2xl border p-3 ${capacity.className} bg-white text-zinc-900`}>
            <div className="text-[10px] font-black uppercase tracking-wide opacity-70">Rollouts</div>
            <div className="mt-1 text-2xl font-black">{weeklyRollouts} / {weeklyCapacity}</div>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
            <div className="text-[10px] font-black uppercase tracking-wide opacity-70">Photog Complete</div>
            <div className="mt-1 text-2xl font-black">{progress.pct}%</div>
          </div>
        </div>

        <div className="mt-4 hidden gap-2.5 sm:grid lg:grid-cols-[4fr_1fr]">
          <section className="schedule-live-premium-glow min-w-0 rounded-[1.35rem] border border-white/10 bg-white/10 p-2.5 text-white">
            <h3 className="text-[13px] font-black">Week Overview</h3>
            <div className={`mt-2 grid gap-1.5 ${liveState.showWeekends ? 'grid-cols-7' : 'grid-cols-5'}`}>
              {days.map(date => {
                const overviewEvents = weekEvents
                  .filter(event => isDateInEventRange(event, date))
                  .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
                const overviewAvailability = availabilityEvents
                  .filter(event => isDateInEventRange(event, date))
                  .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
                return (
                  <div key={`week-overview-${date}`} className="min-w-0 rounded-lg border border-white/10 bg-black/10 p-1.5">
                    <div className="mb-1.5 border-b border-white/10 pb-1 text-center">
                      <div className="text-[9px] font-black uppercase tracking-wide text-white/70">{new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })}</div>
                      <div className="text-[8px] font-semibold text-white/40">{shortDate(date)}</div>
                    </div>
                    {overviewAvailability.length ? (
                      <div className="mb-1.5 flex flex-wrap gap-0.5">
                        {overviewAvailability.map(event => (
                          <div key={`week-overview-availability-${event.id}-${date}`} title={`${event.title}${getEventTimeLabel(event) ? ` • ${getEventTimeLabel(event)}` : ''}`} className={`max-w-full rounded-full border px-1.5 py-0.5 text-[8px] font-black leading-tight ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-700 border-zinc-200'}`}>
                            <span className="block max-w-full truncate">{event.title}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <div className="space-y-1">
                      {overviewEvents.length ? overviewEvents.map(event => {
                        const assignedNames = getScheduleLivePhotographersForDate(event, date);
                        const photographerDisplayNames = primaryPhotographerDisplayNames(assignedNames, event);
                        const assistantDisplay = formatAssistantAssignmentForDate(event, date);
                        const weekOverviewStaffNames = [
                          ...(photographerDisplayNames.length ? photographerDisplayNames : ['TBD']),
                          assistantDisplay
                        ];
                        const weekOverviewStaffLabel = weekOverviewStaffNames.join(', ');
                        const photographerReady = event.status !== SCHEDULE_LIVE_HOLD_STATUS && scheduleLiveDateMeetsPhotographerRequirement(event, date);
                        return (
                          <div key={`week-overview-${event.id}-${date}`} title={`${event.title} • ${weekOverviewStaffLabel}`} className={`min-w-0 rounded-md border px-1.5 py-1 transition-colors ${photographerReady ? 'border-emerald-300/45 bg-emerald-300/15' : 'border-white/10 bg-white/5'}`}>
                            <div className="truncate text-[10px] font-black leading-tight text-white">{event.title}</div>
                            <div className={`mt-px truncate text-[9px] font-bold leading-tight ${photographerReady ? 'text-emerald-100' : 'text-white/45'}`}>{weekOverviewStaffLabel}</div>
                          </div>
                        );
                      }) : (!overviewAvailability.length ? <div className="py-1.5 text-center text-[8px] font-semibold text-white/25">No events</div> : null)}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="schedule-live-premium-glow min-w-0 max-w-full overflow-hidden rounded-[1.35rem] border border-white/10 bg-white/10 p-2">
            <h3 className="text-xs font-black text-white">🎙 Commentary</h3>
            <div className="mt-1.5 flex gap-1">
              <input value={commentText} onChange={(e) => setCommentText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addCommentary(); }} disabled={!authEmail} placeholder="Add note..." className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/90 px-2 py-1.5 text-[10px] text-zinc-900 outline-none" />
              <button type="button" onClick={addCommentary} disabled={!commentText.trim()} className="rounded-xl bg-red-500 px-2 py-1.5 text-[10px] font-black text-white shadow-lg shadow-red-950/30 disabled:opacity-40">Add</button>
            </div>
            <div className="mt-1.5 max-h-[58px] max-w-full min-w-0 space-y-1 overflow-y-auto pr-0.5">
              {(liveState.commentary || []).length ? liveState.commentary.map(entry => (
                <div key={entry.id} className="schedule-live-comment-card min-w-0 rounded-lg border border-white/10 bg-white/10 p-1.5 text-white">
                  <div className="truncate text-[8px] font-black uppercase tracking-wide text-red-100/75">{entry.name || 'User'} • {new Date(entry.savedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}</div>
                  <div className="mt-px line-clamp-1 break-words text-[9px] leading-3 text-white/85 [overflow-wrap:anywhere]">{entry.text}</div>
                </div>
              )) : <div className="rounded-lg border border-dashed border-white/15 bg-white/5 p-2 text-center text-[9px] font-semibold text-white/40">No commentary.</div>}
            </div>
          </section>
        </div>

        <div className="mt-4">
          <section className="min-w-0">
            <div className="mb-3 flex flex-col gap-3 rounded-[1.5rem] border border-white/10 bg-white/10 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={!canControlWeek} onClick={() => changeWeek(-1)} className="rounded-full border border-white/15 bg-white/10 p-2 text-white disabled:opacity-40"><ChevronLeft size={18} /></button>
                <button type="button" disabled={!canControlWeek} onClick={() => changeWeek(1)} className="rounded-full border border-white/15 bg-white/10 p-2 text-white disabled:opacity-40"><ChevronRight size={18} /></button>
                <span className="rounded-full border border-white/15 bg-white/10 px-4 py-2 text-sm font-black text-white">{getScheduleLiveWeekLabel(liveState.weekStart, liveState.showWeekends)}</span>
                {canEdit ? <button type="button" onClick={() => onAddEvent?.(liveState.weekStart)} className="rounded-full border border-emerald-200 bg-white px-4 py-2 text-sm font-black text-zinc-950 shadow-sm transition hover:-translate-y-0.5 hover:bg-emerald-50">+ Add Event</button> : null}
              </div>
              <label className="inline-flex items-center gap-2 text-sm font-bold text-white/85">
                <input type="checkbox" checked={Boolean(liveState.showWeekends)} disabled={!canControlWeek} onChange={(e) => saveLiveState(prev => ({ ...prev, showWeekends: e.target.checked }))} />
                Show weekends
              </label>
            </div>

            <div className={`grid gap-2 sm:gap-3 ${liveState.showWeekends ? 'sm:grid-cols-2 xl:grid-cols-7' : 'sm:grid-cols-2 xl:grid-cols-5'}`}>
              {days.map(date => {
                const dayEvents = weekEvents.filter(event => isDateInEventRange(event, date)).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
                const dayAvailability = availabilityEvents.filter(event => isDateInEventRange(event, date)).sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
                return <div key={date} className="min-h-[180px] rounded-[1.35rem] border border-white/10 bg-white/10 p-2 sm:min-h-[260px]">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-black text-white">{new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' })}</div>
                      <div className="text-xs font-semibold text-white/50">{shortDate(date)}</div>
                      {getHolidayLabels(date).length ? <div className="mt-0.5 space-y-0.5 text-[10px] font-semibold italic leading-tight text-emerald-100/75" title={getHolidayLabels(date).join(', ')}>{getHolidayLabels(date).map(label => <div key={label} className="truncate">{label}</div>)}</div> : null}
                    </div>
                    <span className="rounded-full bg-white/10 px-2 py-1 text-[10px] font-black text-white/70">{dayEvents.length}</span>
                  </div>
                  {dayAvailability.length ? (
                    <div className="mb-2 rounded-xl border border-white/10 bg-black/10 p-1.5">
                      <div className="mb-1 text-[9px] font-black uppercase tracking-[0.14em] text-white/45">Availability</div>
                      <div className="flex flex-wrap gap-1">
                        {dayAvailability.map(event => (
                          <button key={`availability-${event.id}-${date}`} type="button" onClick={() => onClickEvent(event)} className={`max-w-full rounded-full border px-2 py-1 text-left text-[9px] font-black leading-tight shadow-sm transition hover:-translate-y-px ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-700 border-zinc-200'}`} title={`${event.title}${getEventTimeLabel(event) ? ` • ${getEventTimeLabel(event)}` : ''}`}>
                            <span className="block max-w-full truncate">{event.title}{getEventTimeLabel(event) ? ` · ${getEventTimeLabel(event)}` : ''}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <div className="space-y-2">
                    {dayEvents.length ? dayEvents.map(event => <ScheduleLiveEventCard key={`${event.id}-${date}`} event={event} occurrenceDate={date} events={operationalEvents} photographers={photographers} assistants={assistants} onClickEvent={onClickEvent} onAssignPhotographer={assignPhotographer} onRemovePhotographer={removePhotographer} onAssignAssistant={assignAssistant} onRemoveAssistant={removeAssistant} onToggleHold={toggleHold} onToggleComplete={toggleComplete} onUpdateRequirements={updateRequirements} canEdit={canEdit} draggedPhotographer={draggedPhotographer} setDraggedPhotographer={setDraggedPhotographer} />) : <div className="rounded-2xl border border-dashed border-white/15 bg-white/5 p-4 text-center text-xs font-semibold text-white/45">No production events this day.</div>}
                  </div>
                </div>;
              })}
            </div>
          </section>

          {statusMessage ? <div className="mt-4 rounded-2xl border border-white/10 bg-white/10 p-3 text-xs font-semibold text-white/65">{statusMessage}</div> : null}
        </div>
      </div>
      </div>
    </>
  );
}

function buildMonthWeekSegments(events, weekDays, month = null) {
  const monthRange = month ? getMonthDateRange(month) : null;
  const weekStart = weekDays.find(Boolean);
  const weekEnd = [...weekDays].reverse().find(Boolean);
  if (!weekStart || !weekEnd) return [];

  const segments = (events || [])
    .filter(event => event && event.date && event.date <= weekEnd && (event.endDate || event.date) >= weekStart)
    .map(event => {
      const segmentStart = [event.date, weekStart, monthRange?.start].filter(Boolean).sort()[[event.date, weekStart, monthRange?.start].filter(Boolean).length - 1];
      const segmentEnd = [event.endDate || event.date, weekEnd, monthRange?.end].filter(Boolean).sort()[0];
      if (!segmentStart || !segmentEnd || segmentStart > segmentEnd) return null;
      // Position segments by the actual order of the displayed week row instead
      // of Date.getDay(). Positioning by the displayed row keeps Sunday–Saturday
      // Month and Week views aligned without relying on native weekday indexes.
      const startCol = weekDays.indexOf(segmentStart);
      const endCol = weekDays.indexOf(segmentEnd);
      if (startCol < 0 || endCol < 0) return null;
      return {
        event,
        segmentStart,
        segmentEnd,
        startCol,
        endCol,
        span: Math.max(1, endCol - startCol + 1),
        isMultiDay: Boolean(event.endDate && event.endDate !== event.date)
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const aDuration = getEventDateKeysInRange(a.event, a.segmentStart, a.segmentEnd).length;
      const bDuration = getEventDateKeysInRange(b.event, b.segmentStart, b.segmentEnd).length;
      return String(a.segmentStart).localeCompare(String(b.segmentStart)) || bDuration - aDuration || String(a.event.time || '').localeCompare(String(b.event.time || '')) || String(a.event.title || '').localeCompare(String(b.event.title || ''));
    });

  const occupiedRows = [];
  return segments.map(segment => {
    let row = 0;
    while (true) {
      occupiedRows[row] ||= Array(7).fill(false);
      const blocked = occupiedRows[row].some((occupied, col) => occupied && col >= segment.startCol && col <= segment.endCol);
      if (!blocked) break;
      row += 1;
    }
    for (let col = segment.startCol; col <= segment.endCol; col += 1) occupiedRows[row][col] = true;
    return { ...segment, row };
  });
}

function getCalendarMonthCells(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const offset = firstDayOffset(month);
  const totalDays = daysInMonth(month);
  const previousMonthDate = new Date(year, monthNumber - 2, 1, 12, 0, 0);
  const nextMonthDate = new Date(year, monthNumber, 1, 12, 0, 0);
  const previousMonth = `${previousMonthDate.getFullYear()}-${pad2(previousMonthDate.getMonth() + 1)}`;
  const nextMonth = `${nextMonthDate.getFullYear()}-${pad2(nextMonthDate.getMonth() + 1)}`;
  const previousTotal = daysInMonth(previousMonth);
  const cells = [
    ...Array.from({ length: offset }, (_, i) => ({ date: `${previousMonth}-${pad2(previousTotal - offset + i + 1)}`, inCurrentMonth: false })),
    ...Array.from({ length: totalDays }, (_, i) => ({ date: `${month}-${pad2(i + 1)}`, inCurrentMonth: true }))
  ];
  while (cells.length % 7 !== 0) cells.push({ date: `${nextMonth}-${pad2(cells.length - offset - totalDays + 1)}`, inCurrentMonth: false });
  return cells;
}

// Phone-only color swatches use stronger fills from the existing event palette;
// desktop TYPE_COLORS and event type semantics remain unchanged.
const PHONE_CALENDAR_TONES = {
  'Fall Picture Day': { mark: 'bg-[#9DB48A] text-zinc-950', card: 'bg-[#EDF2E7] border-[#C9D7BC]', accent: 'bg-[#7F936D]' },
  'Spring Picture Day': { mark: 'bg-emerald-300 text-emerald-950', card: 'bg-emerald-50 border-emerald-200', accent: 'bg-emerald-500' },
  'Makeup Day': { mark: 'bg-rose-300 text-rose-950', card: 'bg-rose-50 border-rose-200', accent: 'bg-rose-500' },
  Sports: { mark: 'bg-yellow-300 text-yellow-950', card: 'bg-yellow-50 border-yellow-200', accent: 'bg-yellow-500' },
  Seniors: { mark: 'bg-amber-400 text-amber-950', card: 'bg-amber-100 border-amber-300', accent: 'bg-amber-500' },
  'Rain Date': { mark: 'bg-sky-200 text-sky-950', card: 'bg-sky-50 border-sky-200', accent: 'bg-sky-400' },
  'Call or Meeting': { mark: 'bg-zinc-700 text-white', card: 'bg-zinc-100 border-zinc-300', accent: 'bg-zinc-700' },
  'Edit Day': { mark: 'bg-zinc-200 text-zinc-900 border border-zinc-400', card: 'bg-zinc-50 border-zinc-200', accent: 'bg-zinc-400' },
  'Time Off': { mark: 'bg-zinc-400 text-zinc-950', card: 'bg-zinc-100 border-zinc-300', accent: 'bg-zinc-500' },
  'Personal Appointment': { mark: 'bg-zinc-400 text-zinc-950', card: 'bg-zinc-100 border-zinc-300', accent: 'bg-zinc-500' },
  'School Holiday Calendar': { mark: 'bg-zinc-400 text-zinc-950', card: 'bg-zinc-100 border-zinc-300', accent: 'bg-zinc-500' },
  'Special Event': { mark: 'bg-blue-300 text-blue-950', card: 'bg-blue-50 border-blue-200', accent: 'bg-blue-500' },
  Headshots: { mark: 'bg-blue-300 text-blue-950', card: 'bg-blue-50 border-blue-200', accent: 'bg-blue-500' },
  'Family Photos': { mark: 'bg-blue-300 text-blue-950', card: 'bg-blue-50 border-blue-200', accent: 'bg-blue-500' },
  'Photo Booth': { mark: 'bg-pink-300 text-pink-950', card: 'bg-pink-50 border-pink-200', accent: 'bg-pink-500' },
  'Studio Assigned Schools (SAS)': { mark: 'bg-purple-500 text-white', card: 'bg-purple-100 border-purple-300', accent: 'bg-purple-800' }
};
const PHONE_CALENDAR_FALLBACK_TONE = { mark: 'bg-zinc-300 text-zinc-900', card: 'bg-zinc-50 border-zinc-200', accent: 'bg-zinc-400' };
const getPhoneCalendarTone = (type) => PHONE_CALENDAR_TONES[type] || PHONE_CALENDAR_FALLBACK_TONE;

// Keep every event visible in the phone month grid. Allocate another compact
// lane whenever a day is crowded; spanning events retain their continuous bar.
function buildPhoneCalendarWeek(events, cells) {
  const segments = buildMonthWeekSegments(events, cells.map(cell => cell.date), null);
  const ordered = [...segments].sort((a, b) => (b.span > 1 ? 1 : 0) - (a.span > 1 ? 1 : 0) || b.span - a.span);
  const occupied = [];
  const counts = Array(7).fill(0);
  const visible = [];
  ordered.forEach(segment => {
    const mask = ((1 << segment.span) - 1) << segment.startCol;
    for (let col = segment.startCol; col <= segment.endCol; col++) counts[col]++;
    let lane = occupied.findIndex(row => (row & mask) === 0);
    if (lane < 0) {
      lane = occupied.length;
      occupied.push(0);
    }
    occupied[lane] |= mask;
    visible.push({ ...segment, row: lane });
  });
  // 20px for the day number/holiday dot, 15px pill with 2px separation,
  // plus a tiny bottom inset. Quiet weeks retain the same compact height.
  const rowHeight = Math.max(64, 20 + occupied.length * 17 + 3);
  return { cells, visible, counts, rowHeight };
}

function sortPhoneAgendaEvents(events) {
  return [...events].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
}

function PhoneAgendaEvent({ event, date, onClick, showStaff = false }) {
  const tone = getPhoneCalendarTone(event.type);
  const category = event.type === 'Studio Assigned Schools (SAS)' ? 'SAS' : (event.type || 'Event');
  const multiDay = event.endDate && event.endDate !== event.date;
  const showAssignment = showStaff && !isTimeOffEvent(event);
  const photographers = showAssignment ? formatPrimaryPhotographerList(getScheduleLivePhotographersForDate(event, date), 'TBD', event) : '';
  const assistants = showAssignment ? formatAssistantAssignmentForDate(event, date) : '';
  return (
    <button type="button" onClick={() => onClick(event)} className={`relative flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl border py-2.5 pl-4 pr-2.5 text-left transition active:opacity-75 ${tone.card}`}>
      <span className={`absolute inset-y-0 left-0 w-1.5 ${tone.accent}`} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-bold leading-5 text-zinc-950">{event.localBackupOnly ? '⚠ ' : ''}{event.title || 'Untitled event'}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4 text-zinc-600">
          <span className="rounded-full border border-zinc-300/70 bg-white/70 px-1.5 py-0.5 font-semibold text-zinc-800">{category}</span>
          <span>{getEventTimeLabel(event)}</span>
        </span>
        {multiDay ? <span className="mt-1 block text-[11px] font-medium text-zinc-600">{shortDate(event.date)} – {shortDate(event.endDate)}</span> : null}
        {showAssignment ? <span className="mt-1.5 block space-y-0.5 text-xs leading-4 text-zinc-700"><span className="block break-words">Photographers: {photographers}</span><span className="block break-words">Assistants: {assistants}</span></span> : null}
      </span>
      <ChevronRight size={17} className="shrink-0 text-zinc-500" aria-hidden="true" />
    </button>
  );
}

function PhoneDayAgenda({ date, events, onClick, showStaff = false, emptyMessage = '' }) {
  const dayEvents = useMemo(() => sortPhoneAgendaEvents(events.filter(event => isDateInEventRange(event, date))), [date, events]);
  const holidays = getHolidayLabels(date);
  const dayLabel = new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <section aria-label={`Events for ${formatDate(date)}`} className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="min-w-0 text-[15px] font-bold leading-5 tracking-tight text-[#34482c]">{dayLabel}</h2>
        <span className="shrink-0 text-xs font-medium text-zinc-500">{dayEvents.length} {dayEvents.length === 1 ? 'event' : 'events'}</span>
      </div>
      {holidays.length ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-950">{holidays.join(' · ')}</div> : null}
      {dayEvents.length ? dayEvents.map(event => <PhoneAgendaEvent key={event.id} event={event} date={date} onClick={onClick} showStaff={showStaff} />) : <div className="rounded-xl border border-dashed border-zinc-200 bg-white/70 px-3 py-3 text-sm text-zinc-500">{emptyMessage || 'No events scheduled.'}</div>}
    </section>
  );
}

function MobileMonthView({ events, month, onClick, selectedDate, onSelectDate, emptyMessage = '' }) {
  const agendaRef = useRef(null);
  const selectDay = (date) => {
    onSelectDate(date);
    // On short screens reveal the start of the agenda without jumping past the
    // calendar unnecessarily. Normal-height phones keep their current scroll.
    window.requestAnimationFrame(() => {
      const agenda = agendaRef.current;
      if (!agenda) return;
      const top = agenda.getBoundingClientRect().top;
      const nav = document.querySelector('.scheduler-mobile-nav');
      const visibleBottom = nav ? Math.min(window.innerHeight, nav.getBoundingClientRect().top) : window.innerHeight;
      const amount = Math.min(Math.max(0, top - 8), Math.max(0, top + 88 - visibleBottom));
      if (amount > 0) window.scrollBy({ top: amount, behavior: 'auto' });
    });
  };
  const cells = useMemo(() => getCalendarMonthCells(month), [month]);
  const monthEvents = useMemo(() => events.filter(event => event?.date && event.date <= cells[cells.length - 1].date && (event.endDate || event.date) >= cells[0].date), [events, cells]);
  const weekLayouts = useMemo(() => {
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(buildPhoneCalendarWeek(monthEvents, cells.slice(i, i + 7)));
    return weeks;
  }, [cells, monthEvents]);
  const today = todayKey();
  return (
    <div className="min-w-0 space-y-3">
      <div>
        <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-bold uppercase tracking-wide text-zinc-500">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <div key={day}>{day}</div>)}
        </div>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white/85" aria-label={monthLabel(month)}>
          {weekLayouts.map(({ cells: weekDays, visible, counts, rowHeight }, weekIndex) => (
            <div key={weekDays[0].date} className={`relative grid grid-cols-7 ${weekIndex ? 'border-t border-zinc-200' : ''}`} style={{ minHeight: rowHeight }}>
              {weekDays.map((cell, col) => {
                const date = cell.date;
                const isSelected = selectedDate === date;
                const holidays = getHolidayLabels(date);
                return (
                  <button key={date} type="button" onClick={() => selectDay(date)} aria-pressed={isSelected} aria-current={date === today ? 'date' : undefined} aria-label={`${formatDate(date)}, ${counts[col]} ${counts[col] === 1 ? 'event' : 'events'}${holidays.length ? `, ${holidays.join(', ')}` : ''}`} className={`relative h-full min-w-0 border-r border-zinc-100 text-left outline-offset-[-2px] last:border-r-0 focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#657D51] ${isSelected ? 'bg-[#DDE8D2]' : cell.inCurrentMonth ? 'bg-white/60' : 'bg-zinc-50/90'}`}>
                    <span className={`absolute left-1.5 top-0.5 text-[12px] font-bold leading-4 ${date === today ? 'rounded px-0.5 text-[#38592e] underline decoration-2 underline-offset-2' : isSelected || cell.inCurrentMonth ? 'text-zinc-900' : 'text-zinc-400'}`}>{Number(date.slice(-2))}</span>
                    {holidays.length ? <span title={holidays.join(', ')} className="absolute right-1 top-1.5 h-2 w-2 rounded-full bg-amber-500 ring-1 ring-white" aria-hidden="true" /> : null}
                  </button>
                );
              })}
              <div className="pointer-events-none absolute inset-x-0 top-[20px] grid auto-rows-[15px] grid-cols-7 gap-y-0.5">
                {visible.map(({ event, segmentStart, segmentEnd, startCol, span, row, isMultiDay }) => {
                  const startRound = !isMultiDay || segmentStart === event.date ? 'rounded-l-full' : 'rounded-l-sm';
                  const endRound = !isMultiDay || segmentEnd === (event.endDate || event.date) ? 'rounded-r-full' : 'rounded-r-sm';
                  const label = `${event.localBackupOnly ? '⚠ ' : ''}${event.title || 'Untitled event'}`;
                  const eventLabel = isMultiDay ? `${label} • ${getEventDateLabel(event)}` : `${label} • ${formatDate(segmentStart)}`;
                  const tone = event.type === 'Studio Assigned Schools (SAS)' ? 'bg-purple-600 text-white' : getPhoneCalendarTone(event.type).mark;
                  return (
                    <button key={`${event.id}-${segmentStart}-${segmentEnd}`} type="button" onClick={(clickEvent) => { clickEvent.stopPropagation(); onClick(event); }} aria-label={eventLabel} title={eventLabel} className={`pointer-events-auto mx-px block h-[15px] min-w-0 overflow-hidden truncate px-[2px] text-left text-[9px] font-semibold leading-[13px] outline-offset-[-1px] active:opacity-75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-zinc-950 ${startRound} ${endRound} ${tone}`} style={{ gridColumn: `${startCol + 1} / span ${span}`, gridRow: row + 1 }}>
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div ref={agendaRef}><PhoneDayAgenda date={selectedDate} events={monthEvents} onClick={onClick} emptyMessage={emptyMessage} /></div>
    </div>
  );
}


function MonthView({ events, month, onClick, selectedDate, setSelectedDate, setViewMode, onAddEvent, emptyMessage = '' }) {
  const cells = useMemo(() => getCalendarMonthCells(month), [month]);
  const visibleMonthEvents = useMemo(() => {
    const firstVisibleDate = cells[0]?.date;
    const lastVisibleDate = cells[cells.length - 1]?.date;
    if (!firstVisibleDate || !lastVisibleDate) return [];
    return (events || []).filter(event => event?.date && event.date <= lastVisibleDate && (event.endDate || event.date) >= firstVisibleDate);
  }, [events, cells]);
  const weekLayouts = useMemo(() => {
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return weeks.map(weekDays => {
      const dates = weekDays.map(cell => cell.date);
      const segments = buildMonthWeekSegments(visibleMonthEvents, dates, null);
      const visibleRows = Math.max(3, segments.reduce((max, segment) => Math.max(max, segment.row + 1), 0));
      const eventLayerTop = 40;
      const rowMinHeight = Math.max(132, eventLayerTop + 18 + (visibleRows * 34));
      return { weekDays, segments, eventLayerTop, rowMinHeight };
    });
  }, [cells, visibleMonthEvents]);

  return (
    <>
      <div className="hidden overflow-x-auto rounded-3xl border border-zinc-200 bg-white/60 p-3 shadow-sm sm:block sm:p-4">
      <div className="min-w-[560px] sm:min-w-0">
        <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold uppercase tracking-wide text-zinc-500">
          {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => <div key={d}>{d}</div>)}
        </div>
        <div className="mt-2 space-y-2">
          {weekLayouts.map(({ weekDays, segments, eventLayerTop, rowMinHeight }, weekIndex) => {
            return (
              <div key={`week-${weekIndex}`} className="relative grid grid-cols-7 gap-2 overflow-hidden" style={{ minHeight: rowMinHeight }}>
                {weekDays.map((cell, index) => {
                  const date = cell.date;
                  const day = Number(date.slice(-2));
                  return (
                    <div
                      key={date}
                      onDoubleClick={() => { setSelectedDate(date); onAddEvent?.(date); }}
                      title="Double-click to add an event"
                      className={`min-h-[132px] rounded-2xl border p-2 transition ${selectedDate === date ? 'border-[#AEBB9E] bg-[#DDE8D2]/60' : cell.inCurrentMonth ? 'border-zinc-200 bg-cream/80' : 'border-zinc-200 bg-zinc-100/70 opacity-75 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.6)]'}`}
                    >
                      <div className="relative z-20 mb-1 flex min-w-0 items-center gap-1.5 overflow-hidden">
                        <button type="button" onClick={() => { setSelectedDate(date); setViewMode('Day'); }} className={`shrink-0 text-xs font-semibold hover:text-zinc-900 ${cell.inCurrentMonth ? 'text-zinc-500' : 'text-zinc-400'}`}>{day}</button>
                        <HolidayText date={date} className="text-[10px]" />
                      </div>
                    </div>
                  );
                })}

                <div className="pointer-events-none absolute left-0 right-0 z-10 grid grid-cols-7 gap-x-2 gap-y-1.5" style={{ top: eventLayerTop }}>
                  {segments.map(segment => {
                    const { event, segmentStart, segmentEnd, isMultiDay } = segment;
                    const startsOnTrueStart = segmentStart === event.date;
                    const endsOnTrueEnd = segmentEnd === (event.endDate || event.date);
                    const roundedClass = isMultiDay
                      ? `${startsOnTrueStart ? 'rounded-l-xl' : 'rounded-l-sm'} ${endsOnTrueEnd ? 'rounded-r-xl' : 'rounded-r-sm'}`
                      : 'rounded-xl';
                    const labelPrefix = event.localBackupOnly ? '⚠ ' : '';
                    return (
                      <button
                        key={`${event.id}-${segmentStart}-${segmentEnd}`}
                        type="button"
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => { e.stopPropagation(); onClick(event); }}
                        className={`pointer-events-auto relative min-w-0 overflow-hidden truncate border px-2 py-1.5 text-left text-[11px] font-medium shadow-[0_1px_0_rgba(255,255,255,0.65)_inset] ${event.type === 'Studio Assigned Schools (SAS)' ? 'pl-3' : ''} ${roundedClass} ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}`}
                        style={{ gridColumn: `${segment.startCol + 1} / span ${segment.span}`, gridRow: segment.row + 1 }}
                        title={isMultiDay ? `${event.title} • ${getEventDateLabel(event)}` : event.title}
                      >
                        {event.type === 'Studio Assigned Schools (SAS)' ? <span className="absolute inset-y-0 left-0 w-1.5 bg-purple-950" aria-hidden="true" /> : null}
                        {labelPrefix}{event.title}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
        {visibleMonthEvents.length === 0 ? <div className="mt-4 rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-4 text-center text-sm text-zinc-500">{emptyMessage || `No events scheduled for ${monthLabel(month)} yet.`}</div> : null}
      </div>
    </>
  );
}




const ROLLOUT_EVENT_TYPES = new Set([
  'Fall Picture Day',
  'Spring Picture Day',
  'Sports',
  'Seniors',
  'Makeup Day',
  'Rain Date',
  'Family Photos',
  'Headshots',
  'Special Event',
  'Studio Assigned Schools (SAS)'
]);

function isNonRolloutOperationalEvent(event = {}) {
  const title = String(event.title || '').toLowerCase();
  const type = String(event.type || '').toLowerCase();
  return (
    type === 'call/meeting' ||
    type === 'call or meeting' ||
    type === 'edit day' ||
    type === 'photo booth' ||
    type === 'time off' ||
    type === 'personal appointment' ||
    type === 'school holiday calendar' ||
    /\b(call|meeting|huddle|interview|training|edit day|editing day|in-studio|in studio|do not book)\b/.test(title) ||
    /photo\s*booth/.test(title)
  );
}

function isRolloutEvent(event) {
  return event && ROLLOUT_EVENT_TYPES.has(event.type) && !isNonRolloutOperationalEvent(event);
}

function getAssignedPhotographerCount(event) {
  if (!Array.isArray(event?.photographers)) return 0;
  return uniqueCanonicalPhotographers(event.photographers).length;
}

function parseRequiredPhotographerCountFromTitle(title = '') {
  const text = String(title || '').toLowerCase();
  const match = text.match(/(\d+)\s*(?:photogs?|photographers?|teams?|set-?ups?)/i);
  if (match) return Math.max(1, Math.min(6, Number(match[1]) || 1));
  return 1;
}

function parseRequiredAssistantCountFromTitle(title = '') {
  const text = String(title || '').toLowerCase();
  if (/no\s+assist|no\s+asst|no\s+assistant/.test(text)) return 0;
  const match = text.match(/(\d+)\s*(?:assts?|assistants?)/i);
  if (match) return Math.max(0, Math.min(6, Number(match[1]) || 0));
  return 0;
}

function getRequiredPhotographerCount(event = {}) {
  if (isTimeOffEvent(event)) return 0;
  const explicit = Number(event.requiredPhotographers ?? event.required_photographers);
  if (Number.isFinite(explicit) && explicit > 0) return Math.max(1, Math.min(6, explicit));
  // Rollout demand belongs to the scheduled event itself, not to whoever is
  // currently assigned. Assigning or removing a photographer must never change
  // the week's total scheduled workload.
  return Math.max(1, parseRequiredPhotographerCountFromTitle(event.title));
}

function getRequiredAssistantCount(event = {}) {
  if (event.noAssistant) return 0;
  const explicit = Number(event.requiredAssistants ?? event.required_assistants);
  if (Number.isFinite(explicit) && explicit >= 0) return Math.max(0, Math.min(6, explicit));
  const assigned = Array.isArray(event.assistants) ? event.assistants.filter(Boolean).length : 0;
  return Math.max(parseRequiredAssistantCountFromTitle(event.title), assigned);
}

function getRequirementStatusLabel(event = {}, occurrenceDate = '') {
  const assignedPhotogs = occurrenceDate
    ? getScheduleLivePhotographersForDate(event, occurrenceDate).length
    : getAssignedPhotographerCount(event);
  const requiredPhotogs = getRequiredPhotographerCount(event);
  const assignedAssistants = occurrenceDate
    ? getScheduleLiveAssistantsForDate(event, occurrenceDate).length
    : (Array.isArray(event.assistants) ? event.assistants.filter(Boolean).length : 0);
  const requiredAssistants = getRequiredAssistantCount(event);
  const photogLabel = `${assignedPhotogs}/${requiredPhotogs} photographer${requiredPhotogs === 1 ? '' : 's'}`;
  const assistantLabel = event.noAssistant ? 'No assistant' : `${assignedAssistants}/${requiredAssistants} assistant${requiredAssistants === 1 ? '' : 's'}`;
  return `${photogLabel} · ${assistantLabel}`;
}

function eventMeetsPhotographerRequirement(event = {}) {
  return getAssignedPhotographerCount(event) >= getRequiredPhotographerCount(event);
}

function getRolloutCount(event) {
  if (!isRolloutEvent(event)) return 0;
  return getRequiredPhotographerCount(event);
}

function getRolloutCountForOccurrence(event = {}, dateKey = '') {
  if (!isRolloutEvent(event) || !dateKey || !isDateInEventRange(event, dateKey)) return 0;
  return getRequiredPhotographerCount(event);
}

function getRolloutCountForDate(events = [], dateKey = todayKey()) {
  return events
    .filter(event => isDateInEventRange(event, dateKey))
    .reduce((total, event) => total + getRolloutCountForOccurrence(event, dateKey), 0);
}

function getRolloutCountForDateRange(events = [], startKey, endKey, { weekdaysOnly = false } = {}) {
  if (!startKey || !endKey) return 0;
  let total = 0;
  const cursor = new Date(`${startKey}T12:00:00`);
  const end = new Date(`${endKey}T12:00:00`);
  while (cursor <= end) {
    const day = cursor.getDay();
    if (!weekdaysOnly || (day !== 0 && day !== 6)) {
      total += getRolloutCountForDate(events, cursor.toISOString().slice(0, 10));
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return total;
}

function getCapacityTone(rollouts, weeklyCapacity = DEFAULT_WEEKLY_ROLLOUT_CAPACITY) {
  const safeCapacity = Math.max(MIN_WEEKLY_ROLLOUT_CAPACITY, Number(weeklyCapacity) || DEFAULT_WEEKLY_ROLLOUT_CAPACITY);
  // Preserve the old 17-of-21 "Heavy" behavior proportionally as capacity changes.
  const heavyThreshold = Math.max(1, Math.round(safeCapacity * (17 / 21)));
  if (rollouts >= safeCapacity) return {
    label: 'Overloaded',
    className: 'border-rose-200 bg-rose-50 text-rose-800',
    barClassName: 'bg-rose-500'
  };
  if (rollouts >= heavyThreshold) return {
    label: 'Heavy',
    className: 'border-amber-200 bg-amber-50 text-amber-900',
    barClassName: 'bg-amber-500'
  };
  return {
    label: 'Light',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    barClassName: 'bg-emerald-500'
  };
}

function getPhotographerRolloutSummaryForDateRange(events = [], startKey, endKey) {
  const counts = new Map();
  let unassigned = 0;
  (events || []).forEach(event => {
    if (!event || !isRolloutEvent(event) || !startKey || !endKey) return;
    const eventStart = event.date || '';
    const eventEnd = event.endDate || event.date || '';
    if (!eventStart || eventStart > endKey || eventEnd < startKey) return;
    getEventDateKeysInRange(event, startKey, endKey).forEach(dateKey => {
      const required = getRequiredPhotographerCount(event);
      const assigned = getScheduleLivePhotographersForDate(event, dateKey);
      // Personal rollout credit follows the actual assignment, one credit per
      // photographer per event day. Do not cap this list at requiredPhotographers:
      // older/imported events can have a stale requirement of 1 while legitimately
      // carrying multiple assigned photographers. The scheduled-demand total remains
      // requirement-based; this breakdown only answers who is actually working it.
      assigned.forEach(name => {
        const canonical = canonicalPhotographerName(name);
        counts.set(canonical, (counts.get(canonical) || 0) + 1);
      });
      unassigned += Math.max(0, required - assigned.length);
    });
  });
  const summary = Array.from(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (unassigned > 0) summary.push(['Unassigned', unassigned]);
  return summary;
}

function RolloutBreakdownTooltip({ title = "This week's photographer load", start, end, summary = [] }) {
  return (
    <div className="pointer-events-none absolute right-3 top-full z-30 mt-3 w-72 translate-y-1 rounded-3xl border border-zinc-200 bg-white p-4 text-zinc-900 opacity-0 shadow-2xl transition group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100">
      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</div>
      <div className="mt-1 text-sm font-semibold text-zinc-900">{shortDate(start)} – {shortDate(end)}</div>
      <div className="mt-3 space-y-2">
        {summary.length ? summary.map(([name, count]) => (
          <div key={name} className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-100 bg-cream/70 px-3 py-2 text-sm">
            <span className="truncate font-medium">{name}</span>
            <span className="shrink-0 text-xs font-semibold text-zinc-500">{count} rollout{count === 1 ? '' : 's'}</span>
          </div>
        )) : (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-cream/70 p-3 text-sm text-zinc-500">No photographers assigned this week yet.</div>
        )}
      </div>
    </div>
  );
}


function getPhotographerWeekStats(events, date, photographer) {
  const { start, end } = rolloutWeekBounds(date || todayKey());
  const canonicalPhotographer = canonicalPhotographerName(photographer);
  const weekEvents = (events || []).filter(event => event && isRolloutEvent(event) && event.date <= end && (event.endDate || event.date) >= start);
  let rollouts = 0;
  const matchingEvents = [];
  getEventDateKeysInRange({ date: start, endDate: end }, start, end).forEach(dateKey => {
    weekEvents.filter(event => isDateInEventRange(event, dateKey)).forEach(event => {
      if (getScheduleLivePhotographersForDate(event, dateKey).includes(canonicalPhotographer)) {
        rollouts += 1;
        if (!matchingEvents.includes(event)) matchingEvents.push(event);
      }
    });
  });
  const dayEvents = weekEvents.filter(event => isDateInEventRange(event, date) && getScheduleLivePhotographersForDate(event, date).includes(canonicalPhotographer));
  return { rollouts, dayEvents, weekEvents: matchingEvents };
}

function getRecentSchoolPhotographers(schoolName, events) {
  const key = normalizeSchoolLookupKey(schoolName);
  if (!key) return [];
  const matches = (events || [])
    .filter(event => {
      const eventKey = normalizeSchoolLookupKey(event?.canonicalSchool || event?.title || '');
      return eventKey && (eventKey.includes(key) || key.includes(eventKey));
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const seen = new Set();
  const names = [];
  matches.forEach(event => getCurrentSchedulePhotographersForWholeEvent(event).forEach(name => {
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }));
  return names.slice(0, 6);
}

function getSchoolPhotographerHistory(history = []) {
  const map = {};
  history.forEach(event => {
    getCurrentSchedulePhotographersForWholeEvent(event).forEach(name => {
      if (!name) return;
      map[name] ||= { name, count: 0, lastDate: '', lastTitle: '' };
      map[name].count += 1;
      if (!map[name].lastDate || String(event.date || '').localeCompare(map[name].lastDate) > 0) {
        map[name].lastDate = event.date || '';
        map[name].lastTitle = event.title || '';
      }
    });
  });
  return Object.values(map).sort((a, b) => String(b.lastDate).localeCompare(String(a.lastDate)));
}

function PhotographerAssignmentPicker({ photographers, selectedPhotographers, setSelectedPhotographers, events = [], date, schoolName, markPrimary = true }) {
  const recent = getRecentSchoolPhotographers(schoolName, events);
  const toggle = (name) => setSelectedPhotographers(prev => prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]);
  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900">Photographers Assigned</h3>
          <p className="mt-1 text-xs text-zinc-500">Shows selected-date week workload and flags people who recently photographed this school.</p>
        </div>
        {selectedPhotographers.length ? <Pill className="border-zinc-200 bg-cream text-zinc-700">{selectedPhotographers.length} rollout{selectedPhotographers.length === 1 ? '' : 's'}</Pill> : null}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {photographers.map(name => {
          const stats = getPhotographerWeekStats(events, date, name);
          const isSelected = selectedPhotographers.includes(name);
          const isPrimary = markPrimary && isSelected && selectedPhotographers[0] === name;
          const isRecent = recent.includes(name);
          return (
            <button key={name} type="button" onClick={() => toggle(name)} className={`rounded-2xl border p-3 text-left text-sm transition hover:-translate-y-0.5 hover:shadow-sm ${isSelected ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{isPrimary ? `${name}*` : name}</span>
                {isRecent ? <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${isSelected ? 'bg-white/15 text-white' : 'bg-[#DDE8D2] text-zinc-800'}`}>recent</span> : null}
              </div>
              <div className={`mt-1 text-xs ${isSelected ? 'text-white/70' : 'text-zinc-500'}`}>{stats.rollouts} rollout{stats.rollouts === 1 ? '' : 's'} this week{stats.dayEvents.length ? ` · ${stats.dayEvents.length} same-day` : ''}</div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function WeekView({ events, rolloutEvents = events, selectedDate, onClick, rolloutCapacityOverrides = {} }) {
  const { start, end } = weekBounds(selectedDate);
  const { start: rolloutStart, end: rolloutEnd } = rolloutWeekBounds(selectedDate);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const weekEvents = events.filter(event => event && event.date && event.date <= end && (event.endDate || event.date) >= start);
  const weeklyRollouts = getRolloutCountForDateRange(rolloutEvents, rolloutStart, rolloutEnd);
  const weeklyCapacity = getWeeklyRolloutCapacity(rolloutStart, rolloutCapacityOverrides);
  const photographerSummary = getPhotographerRolloutSummaryForDateRange(rolloutEvents, rolloutStart, rolloutEnd);
  const capacity = getCapacityTone(weeklyRollouts, weeklyCapacity);
  const pct = Math.min(100, Math.round((weeklyRollouts / weeklyCapacity) * 100));
  const segments = buildMonthWeekSegments(events, days, null);
  const visibleRows = Math.max(4, segments.reduce((max, segment) => Math.max(max, segment.row + 1), 0));
  const eventLayerTop = 44;
  const rowMinHeight = Math.max(220, eventLayerTop + 16 + (visibleRows * 34));

  return (
    <div className="-mx-px rounded-none border-y border-zinc-200 bg-white/60 p-1.5 shadow-sm sm:mx-0 sm:rounded-3xl sm:border sm:p-4">
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <h2 className="text-sm font-semibold text-zinc-800">Week of {shortDate(start)} – {shortDate(end)}</h2>
        <div tabIndex={0} className={`group relative rounded-2xl border px-4 py-3 outline-none ${capacity.className}`}>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide opacity-75">Weekly Rollouts</div>
              <div className="mt-1 text-lg font-semibold">{weeklyRollouts} / {weeklyCapacity}</div>
            </div>
            <Pill className="border-current bg-white/60 text-current">{capacity.label}</Pill>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/70">
            <div className={`h-full rounded-full ${capacity.barClassName}`} style={{ width: `${pct}%` }} />
          </div>
          <RolloutBreakdownTooltip start={rolloutStart} end={rolloutEnd} summary={photographerSummary} />
        </div>
      </div>

      <div className="-mx-1.5 overflow-x-auto rounded-none border-y border-zinc-200 bg-white/60 p-0.5 shadow-sm sm:mx-0 sm:rounded-3xl sm:border sm:p-4">
        <div className="min-w-[760px]">
          <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold uppercase tracking-wide text-zinc-500">
            {days.map(date => <div key={`heading-${date}`}>{new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' })}</div>)}
          </div>
          <div className="mt-2 relative grid grid-cols-7 gap-2 overflow-hidden" style={{ minHeight: rowMinHeight }}>
            {days.map(date => (
              <div key={date} className="min-h-[220px] sm:min-h-[320px] rounded-2xl border border-zinc-200 bg-cream/80 p-2">
                <div className="relative z-20 mb-1 flex min-w-0 items-center gap-1.5 overflow-hidden">
                  <span className="shrink-0 text-xs font-semibold text-zinc-500">{Number(date.slice(-2))}</span>
                  <HolidayText date={date} className="text-[10px]" />
                </div>
              </div>
            ))}
            <div className="pointer-events-none absolute left-0 right-0 z-10 grid grid-cols-7 gap-x-2 gap-y-1.5" style={{ top: eventLayerTop }}>
              {segments.map(segment => {
                const { event, segmentStart, segmentEnd, isMultiDay } = segment;
                const startsOnTrueStart = segmentStart === event.date;
                const endsOnTrueEnd = segmentEnd === (event.endDate || event.date);
                const roundedClass = isMultiDay
                  ? `${startsOnTrueStart ? 'rounded-l-xl' : 'rounded-l-sm'} ${endsOnTrueEnd ? 'rounded-r-xl' : 'rounded-r-sm'}`
                  : 'rounded-xl';
                const labelPrefix = event.localBackupOnly ? '⚠ ' : '';
                return (
                  <button
                    key={`${event.id}-${segmentStart}-${segmentEnd}`}
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onClick(event); }}
                    className={`pointer-events-auto relative min-w-0 overflow-hidden truncate border px-2 py-1.5 text-left text-[11px] font-medium shadow-[0_1px_0_rgba(255,255,255,0.65)_inset] ${event.type === 'Studio Assigned Schools (SAS)' ? 'pl-3' : ''} ${roundedClass} ${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}`}
                    style={{ gridColumn: `${segment.startCol + 1} / span ${segment.span}`, gridRow: segment.row + 1 }}
                    title={isMultiDay ? `${event.title} • ${getEventDateLabel(event)}` : event.title}
                  >
                    {event.type === 'Studio Assigned Schools (SAS)' ? <span className="absolute inset-y-0 left-0 w-1.5 bg-purple-950" aria-hidden="true" /> : null}
                    {labelPrefix}{event.title}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DayView({ events, onClick, selectedDate, emptyMessage = '' }) {
  const dayEvents = events.filter(event => isDateInEventRange(event, selectedDate));
  if (!dayEvents.length) return (
    <div className="rounded-3xl border border-zinc-200 bg-white/60 p-8 text-center text-sm text-zinc-500 shadow-sm">
      <div className="mb-2 flex min-w-0 items-center justify-center gap-2 overflow-hidden text-sm font-semibold text-zinc-800">
        <span className="shrink-0">{formatDate(selectedDate)}</span>
        <HolidayText date={selectedDate} className="text-xs" />
      </div>
      <div>{emptyMessage || 'No events scheduled yet.'}</div>
    </div>
  );
  return (
    <div className="rounded-3xl border border-zinc-200 bg-white/60 p-4 shadow-sm">
      <div className="mb-2 flex min-w-0 items-center gap-2 overflow-hidden">
        <h2 className="shrink-0 text-sm font-semibold text-zinc-800">{formatDate(selectedDate)}</h2>
        <HolidayText date={selectedDate} className="text-xs" />
      </div>
      <div className="grid gap-3 md:grid-cols-2">{dayEvents.map(event => <EventCard key={event.id} event={event} onClick={onClick} />)}</div>
    </div>
  );
}




function schoolKey(value = '') {
  return String(value).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
}

function schoolMatchesEvent(schoolName, event) {
  const school = normalizeSchoolMatchKey(schoolName);
  const canonical = normalizeSchoolMatchKey(event?.canonicalSchool || '');
  const title = schoolKey(event?.title || '');
  const looseSchool = schoolKey(schoolName);
  if (!school && !looseSchool) return false;

  // Canonical school names are intentional. If an event already has a canonical
  // school label, only show it under that exact School List match/alias. This
  // prevents broad pages like "Duanesburg" from continuing to show events that
  // were reassigned to "Duanesburg MS/HS" or "Duanesburg Elementary".
  if (canonical) return canonical === school;

  // Older imported/unlinked events may not have a canonical school yet. For those
  // legacy records only, keep using the loose title fallback so history is not lost.
  if (title && looseSchool && title.includes(looseSchool)) return true;
  return false;
}

function getSchoolHistory(schoolName, events = EVENTS) {
  return events
    .filter(event => schoolMatchesEvent(schoolName, event))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function getSchoolHistoryForNames(schoolNames = [], events = EVENTS) {
  const names = schoolNames.filter(Boolean);
  return events
    .filter(event => {
      // If an event has a true school_id link, do not let loose title/name matching
      // keep it attached to an old/generic school history after it is reassigned.
      if (event?.schoolId) return false;
      return names.some(name => schoolMatchesEvent(name, event));
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

function getSchoolHistoryForSchool(school = {}, mergedSourceSchools = [], events = EVENTS) {
  const linkedIds = new Set([school?.id, ...(mergedSourceSchools || []).map(item => item?.id)].filter(Boolean));
  const names = [school?.name, school?.originalName, ...(mergedSourceSchools || []).flatMap(item => [item?.name, item?.originalName])].filter(Boolean);
  return events
    .filter(event => {
      // True school links are authoritative. Once an event is linked to a canonical
      // school, it should move out of the old/generic school history immediately.
      if (event?.schoolId) return linkedIds.has(event.schoolId);
      return names.some(name => schoolMatchesEvent(name, event));
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

function normalizeSchoolOverride(school = {}, override = {}) {
  return {
    ...school,
    ...override,
    name: override.name || school.name,
    irm: override.irm ?? school.irm,
    notes: override.notes ?? school.notes,
    referenceImages: override.referenceImages ?? school.referenceImages ?? []
  };
}

function getSeasonLabel(date) {
  if (date >= '2025-03-01' && date <= '2025-06-30') return 'Spring 2025';
  if (date >= '2025-09-01' && date <= '2025-11-30') return 'Fall 2025';
  if (date >= '2026-03-01' && date <= '2026-06-30') return 'Spring 2026';
  if (date >= '2026-09-01' && date <= '2026-11-30') return 'Fall 2026';
  if (date >= '2027-01-01' && date <= '2027-06-30') return 'Spring 2027';
  return date.slice(0, 4);
}


const DISTRICT_DISPLAY_NAMES = {
  'Albany': 'Albany School District',
  'Nisky': 'Niskayuna School District',
  'Shen': 'Shenendehowa School District',
  'Cairo-Durham': 'Cairo-Durham School District',
  'BKW': 'Berne-Knox-Westerlo School District',
  'Waterford-Halfmoon': 'Waterford-Halfmoon School District',
  'Duanesburg': 'Duanesburg School District'
};

const SCHOOL_DISPLAY_OVERRIDES = {
  'Albany - ASH': 'Albany School of Humanities (Albany School District)',
  'Albany - Arbor Hill': 'Arbor Hill Elementary School (Albany School District)',
  'Albany - Eagle Point': 'Eagle Point Elementary School (Albany School District)',
  'Albany - Hackett': 'William S. Hackett Middle School (Albany School District)',
  'Albany - Myers': 'Stephen and Harriet Myers Middle School (Albany School District)',
  'Nisky - Craig Elem': 'Craig Elementary School (Niskayuna School District)',
  'Nisky - Glencliff Elem': 'Glencliff Elementary School (Niskayuna School District)',
  'Nisky - Rosendale Elem': 'Rosendale Elementary School (Niskayuna School District)',
  'Shen - Arongen': 'Arongen Elementary School (Shenendehowa School District)',
  'Shen - Karigon': 'Karigon Elementary School (Shenendehowa School District)',
  'Shen - Okte': 'Okte Elementary School (Shenendehowa School District)',
  'Shen - Orenda': 'Orenda Elementary School (Shenendehowa School District)',
  'Shen - Shatekon': 'Shatekon Elementary School (Shenendehowa School District)',
  'Shen - Skano': 'Skano Elementary School (Shenendehowa School District)',
  'Shen - Tesago': 'Tesago Elementary School (Shenendehowa School District)'
};

function getCarrieSchoolDisplayName(schoolName = '') {
  if (SCHOOL_DISPLAY_OVERRIDES[schoolName]) return SCHOOL_DISPLAY_OVERRIDES[schoolName];
  const parts = String(schoolName).split(' - ');
  if (parts.length >= 2) {
    const prefix = parts[0].trim();
    const base = parts.slice(1).join(' - ').trim();
    const district = DISTRICT_DISPLAY_NAMES[prefix];
    if (district) return `${base} (${district})`;
  }
  return schoolName;
}

function chooseCarrieReferenceEvent(history = []) {
  const fall2025 = history.filter(event => event && event.date >= '2025-09-01' && event.date <= '2025-11-30');
  const fallPictureDays = fall2025.filter(event => event.type === 'Fall Picture Day');
  if (fallPictureDays.length) return fallPictureDays[0];
  return fall2025[0] || history[history.length - 1] || null;
}

function chooseCarrieSpringReferenceEvent(history = []) {
  const spring2026 = history.filter(event => event && event.date >= '2026-01-01' && event.date <= '2026-06-30');
  const springPictureDays = spring2026.filter(event => event.type === 'Spring Picture Day');
  if (springPictureDays.length) return springPictureDays[0];
  return spring2026[0] || null;
}

function getUniqueNamesFromEvents(events = [], key = 'photographers') {
  return [...new Set(events.flatMap(event => event?.[key] || []).filter(Boolean))];
}


function getPictureDayInfoHistory(history = []) {
  return history
    .filter(event => event?.notes && String(event.notes).trim() && String(event.notes).trim() !== '—')
    .map(event => ({
      ...event,
      season: getSeasonLabel(event.date)
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

function isCarrieFall2026ScheduledEvent(event) {
  if (!event || event.removed || event.active === false) return false;

  // Carrie's Fall booking workspace intentionally covers the full operational
  // season shown in Date Availability: August through December. Previously this
  // check only recognized September-November, so valid August/December events
  // (especially Seniors) stayed incorrectly in To Be Scheduled.
  const eventStart = String(event.date || '');
  const eventEnd = String(event.endDate || event.date || '');
  if (!eventStart || eventStart > '2026-12-31' || eventEnd < '2026-08-01') return false;

  const internalOnlyTypes = new Set(['Call or Meeting', 'Time Off', 'Personal Appointment', 'Edit Day', 'Rain Date', 'School Holiday Calendar']);
  return !internalOnlyTypes.has(event.type);
}

function eventMatchesSchoolIdentity(event, school = {}, mergedSourceSchools = []) {
  if (!event || !school) return false;
  const linkedIds = new Set([school.id, ...(mergedSourceSchools || []).map(item => item?.id)].filter(Boolean));
  if (event.schoolId && linkedIds.size) return linkedIds.has(event.schoolId);

  const names = [school.name, school.originalName, ...(mergedSourceSchools || []).flatMap(item => [item?.name, item?.originalName])].filter(Boolean);
  return names.some(name => schoolMatchesEvent(name, event));
}

function schoolHasCarrieFall2026ScheduledEvent(school = {}, mergedSourceSchools = [], events = EVENTS) {
  return events.some(event => isCarrieFall2026ScheduledEvent(event) && eventMatchesSchoolIdentity(event, school, mergedSourceSchools));
}

function isCarrieSpring2027ScheduledEvent(event) {
  if (!event || event.removed || event.active === false) return false;

  const eventStart = String(event.date || '');
  const eventEnd = String(event.endDate || event.date || '');
  if (!eventStart || eventStart > '2027-06-30' || eventEnd < '2027-01-01') return false;

  const internalOnlyTypes = new Set(['Call or Meeting', 'Time Off', 'Personal Appointment', 'Edit Day', 'Rain Date', 'School Holiday Calendar']);
  return !internalOnlyTypes.has(event.type);
}

function schoolHasCarrieSpring2027ScheduledEvent(school = {}, mergedSourceSchools = [], events = EVENTS) {
  return events.some(event => isCarrieSpring2027ScheduledEvent(event) && eventMatchesSchoolIdentity(event, school, mergedSourceSchools));
}

function getFall2026ScheduledSchools(events = EVENTS) {
  return new Set(
    events.filter(event => isCarrieFall2026ScheduledEvent(event) && event.canonicalSchool)
      .map(event => schoolKey(event.canonicalSchool))
  );
}

function getSchoolsToSchedule(events = EVENTS) {
  const scheduled2026 = getFall2026ScheduledSchools(events);
  return SCHOOLS
    .filter(school => !scheduled2026.has(schoolKey(school.name)))
    .map(school => {
      const history = getSchoolHistory(school.name, events);
      const fall2025 = history.filter(event => event && event.date >= '2025-09-01' && event.date <= '2025-11-30');
      const fallPictureDayEvents = fall2025.filter(event => event.type === 'Fall Picture Day');
      const referenceEvent = chooseCarrieReferenceEvent(history);
      return {
        ...school,
        displayName: getCarrieSchoolDisplayName(school.name),
        history,
        fall2025,
        fallPictureDayEvents,
        lastEvent: referenceEvent,
        referencePhotographers: getUniqueNamesFromEvents(fallPictureDayEvents.length ? fallPictureDayEvents : referenceEvent ? [referenceEvent] : [], 'photographers'),
        status: 'Needs Fall 2026 Scheduling'
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getSchoolsToScheduleFromList(schoolsList = SCHOOLS, events = EVENTS) {
  const allSchools = (Array.isArray(schoolsList) ? schoolsList : []).filter(Boolean);

  const mergedSourcesByTarget = {};
  allSchools.forEach((school) => {
    if (school?.mergedInto) {
      mergedSourcesByTarget[school.mergedInto] ||= [];
      mergedSourcesByTarget[school.mergedInto].push(school.originalName || school.name);
    }
  });

  return allSchools
    .filter(school => school.active !== false && !school.mergedInto)
    .filter(school => !school.noFallSchedulingFall2026)
    .map(school => {
      const mergedFrom = mergedSourcesByTarget[school.originalName || school.name] || [];
      const mergedSourceSchools = mergedFrom.map(name => allSchools.find(item => (item.originalName || item.name) === name)).filter(Boolean);
      if (schoolHasCarrieFall2026ScheduledEvent(school, mergedSourceSchools, events)) return null;
      const history = getSchoolHistoryForSchool(school, mergedSourceSchools, events);
      const fall2025 = history.filter(event => event && event.date >= '2025-09-01' && event.date <= '2025-11-30');
      const fallPictureDayEvents = fall2025.filter(event => event.type === 'Fall Picture Day');
      const referenceEvent = chooseCarrieReferenceEvent(history);
      const mergedNotes = mergedSourceSchools.map(item => item.notes).filter(Boolean);
      const notes = [school.notes, ...mergedNotes.map((note, index) => `Merged from ${mergedSourceSchools[index]?.name || mergedFrom[index]}:\n${note}`)].filter(Boolean).join('\n\n');

      return {
        ...school,
        notes,
        referenceImages: [...(school.referenceImages || []), ...mergedSourceSchools.flatMap(item => item.referenceImages || [])],
        mergedFrom: mergedSourceSchools.map(item => item.name),
        displayName: getCarrieSchoolDisplayName(school.name),
        history,
        fall2025,
        fallPictureDayEvents,
        lastEvent: referenceEvent,
        referencePhotographers: getUniqueNamesFromEvents(fallPictureDayEvents.length ? fallPictureDayEvents : referenceEvent ? [referenceEvent] : [], 'photographers'),
        status: 'Needs Fall 2026 Scheduling'
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getSchoolsToScheduleSpring2027FromList(schoolsList = SCHOOLS, events = EVENTS) {
  const allSchools = (Array.isArray(schoolsList) ? schoolsList : []).filter(Boolean);

  const mergedSourcesByTarget = {};
  allSchools.forEach((school) => {
    if (school?.mergedInto) {
      mergedSourcesByTarget[school.mergedInto] ||= [];
      mergedSourcesByTarget[school.mergedInto].push(school.originalName || school.name);
    }
  });

  return allSchools
    .filter(school => school.active !== false && !school.mergedInto)
    .filter(school => !school.noSpringSchedulingSpring2027)
    .map(school => {
      const mergedFrom = mergedSourcesByTarget[school.originalName || school.name] || [];
      const mergedSourceSchools = mergedFrom.map(name => allSchools.find(item => (item.originalName || item.name) === name)).filter(Boolean);
      if (schoolHasCarrieSpring2027ScheduledEvent(school, mergedSourceSchools, events)) return null;
      const history = getSchoolHistoryForSchool(school, mergedSourceSchools, events);
      const spring2026 = history.filter(event => event && event.date >= '2026-01-01' && event.date <= '2026-06-30');
      const springPictureDayEvents = spring2026.filter(event => event.type === 'Spring Picture Day');
      const referenceEvent = chooseCarrieSpringReferenceEvent(history);
      const mergedNotes = mergedSourceSchools.map(item => item.notes).filter(Boolean);
      const notes = [school.notes, ...mergedNotes.map((note, index) => `Merged from ${mergedSourceSchools[index]?.name || mergedFrom[index]}:\n${note}`)].filter(Boolean).join('\n\n');

      return {
        ...school,
        notes,
        referenceImages: [...(school.referenceImages || []), ...mergedSourceSchools.flatMap(item => item.referenceImages || [])],
        mergedFrom: mergedSourceSchools.map(item => item.name),
        displayName: getCarrieSchoolDisplayName(school.name),
        history,
        spring2026,
        springPictureDayEvents,
        lastEvent: referenceEvent,
        referencePhotographers: getUniqueNamesFromEvents(springPictureDayEvents.length ? springPictureDayEvents : referenceEvent ? [referenceEvent] : [], 'photographers'),
        status: 'Needs Spring 2027 Scheduling'
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getCarrie2026To2027Availability(events = EVENTS, photographers = PHOTOGRAPHERS, rolloutCapacityOverrides = {}) {
  // v2.17 performance rule: build the date/rollout indexes once instead of
  // rescanning the complete schedule for every one of the ~334 availability days.
  // Include the full boundary weeks so weekly rollout totals remain identical to
  // the previous Sunday–Saturday calculation at the Aug/Jun edges.
  const availabilityStart = '2026-08-01';
  const availabilityEnd = '2027-06-30';
  const expandedStart = rolloutWeekBounds(availabilityStart).start;
  const expandedEnd = rolloutWeekBounds(availabilityEnd).end;
  const scheduledByDate = new Map();
  const dayRolloutsByDate = new Map();
  const weekRolloutsByStart = new Map();

  (events || []).forEach(event => {
    if (!event?.date) return;
    const eventEnd = event.endDate || event.date;
    if (event.date > expandedEnd || eventEnd < expandedStart) return;
    const rangeStart = event.date > expandedStart ? event.date : expandedStart;
    const rangeEnd = eventEnd < expandedEnd ? eventEnd : expandedEnd;
    const rolloutCount = isRolloutEvent(event) ? getRequiredPhotographerCount(event) : 0;

    getEventDateKeysInRange(event, rangeStart, rangeEnd).forEach(dateKey => {
      if (dateKey >= availabilityStart && dateKey <= availabilityEnd) {
        const scheduled = scheduledByDate.get(dateKey) || [];
        scheduled.push(event);
        scheduledByDate.set(dateKey, scheduled);
        if (rolloutCount) dayRolloutsByDate.set(dateKey, (dayRolloutsByDate.get(dateKey) || 0) + rolloutCount);
      }
      if (rolloutCount) {
        const weekStart = rolloutWeekBounds(dateKey).start;
        weekRolloutsByStart.set(weekStart, (weekRolloutsByStart.get(weekStart) || 0) + rolloutCount);
      }
    });
  });

  const dates = [];
  const start = new Date(`${availabilityStart}T12:00:00`);
  const end = new Date(`${availabilityEnd}T12:00:00`);
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    const { start: weekStart, end: weekEnd } = rolloutWeekBounds(key);
    const scheduled = scheduledByDate.get(key) || [];
    const dayRollouts = dayRolloutsByDate.get(key) || 0;
    const weekRollouts = weekRolloutsByStart.get(weekStart) || 0;
    const weeklyCapacity = getWeeklyRolloutCapacity(weekStart, rolloutCapacityOverrides);
    const remainingWeekRollouts = Math.max(0, weeklyCapacity - weekRollouts);
    const capacity = getCapacityTone(weekRollouts, weeklyCapacity);
    dates.push({ date: key, scheduledCount: scheduled.length, scheduled, dayRollouts, weekRollouts, weeklyCapacity, remainingWeekRollouts, capacity, weekStart, weekEnd });
  }
  return dates;
}


const SCHOOL_IMAGE_BUCKET = 'school-reference-images';
const SCHOOL_IMAGE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const SCHOOL_IMAGE_COMPRESS_THRESHOLD_BYTES = 2.5 * 1024 * 1024;
const SCHOOL_IMAGE_MAX_DIMENSION = 1800;
const SCHOOL_IMAGE_CATEGORIES = [
  { value: 'parking', label: 'Parking' },
  { value: 'entrance', label: 'Entrance' },
  { value: 'setup', label: 'Setup' },
  { value: 'other', label: 'Other' }
];

function normalizeSchoolImageCategory(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return SCHOOL_IMAGE_CATEGORIES.some(category => category.value === normalized) ? normalized : 'other';
}

function schoolImageCategoryLabel(value) {
  const normalized = normalizeSchoolImageCategory(value);
  return SCHOOL_IMAGE_CATEGORIES.find(category => category.value === normalized)?.label || 'Other';
}

function sanitizeSchoolImageFilename(name = 'image') {
  const cleaned = String(name || 'image')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'image';
}

function schoolImageCaptionFromFilename(name = '') {
  return String(name || 'Reference image').replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'Reference image';
}

async function prepareSchoolImageUpload(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Please choose an image file.');
  if (file.size > SCHOOL_IMAGE_MAX_UPLOAD_BYTES) throw new Error(`${file.name} is larger than 10 MB.`);
  if (file.size <= SCHOOL_IMAGE_COMPRESS_THRESHOLD_BYTES || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return file;

  return await new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, SCHOOL_IMAGE_MAX_DIMENSION / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
        const width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
        const height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        context.drawImage(image, 0, 0, width, height);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(objectUrl);
          if (!blob || blob.size >= file.size) {
            resolve(file);
            return;
          }
          const baseName = sanitizeSchoolImageFilename(file.name.replace(/\.[^/.]+$/, ''));
          resolve(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
        }, 'image/jpeg', 0.84);
      } catch (_) {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    image.src = objectUrl;
  });
}

function SchoolImagesSection({ school, canEdit = false, compact = false }) {
  const [images, setImages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [editingMetaId, setEditingMetaId] = useState(null);
  const [captionDraft, setCaptionDraft] = useState('');
  const [categoryDraft, setCategoryDraft] = useState('other');
  const [draggedImageId, setDraggedImageId] = useState(null);
  const [viewerIndex, setViewerIndex] = useState(null);
  const fileInputRef = useRef(null);

  const schoolIds = useMemo(() => Array.from(new Set([
    school?.id,
    ...(school?.imageSchoolIds || [])
  ].filter(Boolean))), [school?.id, JSON.stringify(school?.imageSchoolIds || [])]);

  const legacyImages = Array.isArray(school?.referenceImages) ? school.referenceImages.filter(image => image?.src) : [];
  const viewerImages = useMemo(() => [
    ...images.filter(image => image?.signedUrl).map(image => ({
      key: `stored-${image.id}`,
      src: image.signedUrl,
      caption: image.caption || 'School reference image',
      category: schoolImageCategoryLabel(image.image_type),
      legacy: false
    })),
    ...legacyImages.map((image, index) => ({
      key: `legacy-${image.id || index}`,
      src: image.src,
      caption: image.caption || 'School reference image',
      category: 'Legacy',
      legacy: true
    }))
  ], [images, legacyImages]);

  const loadImages = async () => {
    if (!schoolIds.length || !hasSupabaseEnv()) {
      setImages([]);
      return;
    }
    const supabase = createClient();
    if (!supabase) return;
    setLoading(true);
    setMessage('');
    const { data, error } = await supabase
      .from('school_images')
      .select('id, school_id, storage_path, caption, image_type, sort_order, created_at, updated_at')
      .in('school_id', schoolIds)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: false });

    if (error) {
      console.warn('Could not load School List images', error);
      setImages([]);
      setMessage('School Reference Images are unavailable. Run the included v2.15 SQL if it has not been installed yet.');
      setLoading(false);
      return;
    }

    const rows = data || [];
    setImages(rows.map(row => ({
      ...row,
      image_type: normalizeSchoolImageCategory(row.image_type),
      signedUrl: row.storage_path ? `/api/scheduler-reference-image?id=${encodeURIComponent(row.id)}` : ''
    })));
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      await loadImages();
    };
    run();
    return () => { cancelled = true; };
  }, [schoolIds.join('|')]);

  useEffect(() => {
    if (viewerIndex === null) return;
    if (!viewerImages.length) setViewerIndex(null);
    else if (viewerIndex >= viewerImages.length) setViewerIndex(viewerImages.length - 1);
  }, [viewerImages.length, viewerIndex]);

  useEffect(() => {
    if (viewerIndex === null || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setViewerIndex(null);
      if (event.key === 'ArrowLeft' && viewerImages.length > 1) setViewerIndex(current => (current - 1 + viewerImages.length) % viewerImages.length);
      if (event.key === 'ArrowRight' && viewerImages.length > 1) setViewerIndex(current => (current + 1) % viewerImages.length);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewerIndex, viewerImages.length]);

  const handleUpload = async (event) => {
    const files = Array.from(event.target.files || []).slice(0, 8);
    event.target.value = '';
    if (!files.length || !school?.id || uploading) return;
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected. Images were not uploaded.');
      return;
    }
    setUploading(true);
    setMessage('');
    try {
      const currentMaxSort = images.reduce((max, image) => Math.max(max, Number(image.sort_order) || 0), 0);
      for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
        const originalFile = files[fileIndex];
        const preparedFile = await prepareSchoolImageUpload(originalFile);
        const randomId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const storagePath = `${school.id}/${randomId}-${sanitizeSchoolImageFilename(preparedFile.name)}`;
        const uploadResult = await supabase.storage.from(SCHOOL_IMAGE_BUCKET).upload(storagePath, preparedFile, {
          cacheControl: '3600',
          contentType: preparedFile.type || originalFile.type || 'image/jpeg',
          upsert: false
        });
        if (uploadResult.error) throw new Error(`Could not upload ${originalFile.name}: ${uploadResult.error.message}`);

        const insertResult = await supabase.from('school_images').insert({
          school_id: school.id,
          storage_path: storagePath,
          caption: schoolImageCaptionFromFilename(originalFile.name),
          image_type: 'other',
          sort_order: currentMaxSort + ((fileIndex + 1) * 10)
        });
        if (insertResult.error) {
          await supabase.storage.from(SCHOOL_IMAGE_BUCKET).remove([storagePath]);
          throw new Error(`The image file uploaded, but Scheduler could not save its School List record: ${insertResult.error.message}`);
        }
      }
      setMessage(`${files.length} image${files.length === 1 ? '' : 's'} added.`);
      await loadImages();
    } catch (error) {
      console.warn('Could not upload School List image', error);
      setMessage(error?.message || 'Could not upload the image.');
    } finally {
      setUploading(false);
    }
  };

  const beginMetaEdit = (image) => {
    setEditingMetaId(image.id);
    setCaptionDraft(image.caption || '');
    setCategoryDraft(normalizeSchoolImageCategory(image.image_type));
  };

  const saveMetadata = async (image) => {
    const supabase = createClient();
    if (!supabase || !image?.id) return;
    const cleanCaption = String(captionDraft || '').trim();
    const cleanCategory = normalizeSchoolImageCategory(categoryDraft);
    const { error } = await supabase.from('school_images').update({
      caption: cleanCaption || null,
      image_type: cleanCategory,
      updated_at: new Date().toISOString()
    }).eq('id', image.id);
    if (error) {
      setMessage(`Could not update image details: ${error.message}`);
      return;
    }
    setImages(current => current.map(item => item.id === image.id ? { ...item, caption: cleanCaption, image_type: cleanCategory } : item));
    setEditingMetaId(null);
    setCaptionDraft('');
    setCategoryDraft('other');
  };

  const persistImageOrder = async (nextImages) => {
    if (!canEdit || nextImages.length < 2) return;
    const previousImages = images;
    const normalized = nextImages.map((image, index) => ({ ...image, sort_order: (index + 1) * 10 }));
    setImages(normalized);
    const supabase = createClient();
    if (!supabase) return;
    const updatedAt = new Date().toISOString();
    const results = await Promise.all(normalized.map(image => supabase.from('school_images').update({
      sort_order: image.sort_order,
      updated_at: updatedAt
    }).eq('id', image.id)));
    const failed = results.find(result => result.error);
    if (failed?.error) {
      setImages(previousImages);
      setMessage(`Could not save image order: ${failed.error.message}`);
      return;
    }
    setMessage('Image order saved.');
  };

  const reorderImage = (draggedId, targetId) => {
    if (!draggedId || !targetId || draggedId === targetId) return;
    const fromIndex = images.findIndex(image => image.id === draggedId);
    const toIndex = images.findIndex(image => image.id === targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const next = [...images];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    persistImageOrder(next);
  };

  const moveImage = (imageId, direction) => {
    const currentIndex = images.findIndex(image => image.id === imageId);
    const nextIndex = currentIndex + direction;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= images.length) return;
    const next = [...images];
    [next[currentIndex], next[nextIndex]] = [next[nextIndex], next[currentIndex]];
    persistImageOrder(next);
  };

  const removeImage = async (image) => {
    if (!image?.id) return;
    if (typeof window !== 'undefined' && !window.confirm('Remove this image from the School List?')) return;
    const supabase = createClient();
    if (!supabase) return;
    const { error: metadataError } = await supabase.from('school_images').delete().eq('id', image.id);
    if (metadataError) {
      setMessage(`Could not remove image: ${metadataError.message}`);
      return;
    }
    const { error: storageError } = await supabase.storage.from(SCHOOL_IMAGE_BUCKET).remove([image.storage_path]);
    if (storageError) console.warn('School image metadata was removed but the Storage object could not be deleted', storageError);
    setImages(current => current.filter(item => item.id !== image.id));
    setMessage('Image removed.');
  };

  const openStoredImage = (imageId) => {
    const index = viewerImages.findIndex(item => item.key === `stored-${imageId}`);
    if (index >= 0) setViewerIndex(index);
  };

  const openLegacyImage = (image, index) => {
    const key = `legacy-${image.id || index}`;
    const viewerItemIndex = viewerImages.findIndex(item => item.key === key);
    if (viewerItemIndex >= 0) setViewerIndex(viewerItemIndex);
  };

  const shiftViewer = (direction) => {
    if (!viewerImages.length || viewerIndex === null) return;
    setViewerIndex((viewerIndex + direction + viewerImages.length) % viewerImages.length);
  };

  const hasImages = images.length > 0 || legacyImages.length > 0;
  const currentViewerImage = viewerIndex !== null ? viewerImages[viewerIndex] : null;

  return (
    <div className={`${compact ? '' : 'max-w-4xl'} rounded-2xl border border-zinc-200 bg-white/70 p-3 text-xs text-zinc-600`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800"><ImageIcon size={16} /> School Reference Images ({images.length + legacyImages.length})</div>
          <div className="mt-0.5 text-[11px] leading-4 text-zinc-500">Parking, entrances, setup references, and other school-specific visuals.</div>
          {canEdit && images.length > 1 ? <div className="mt-1 text-[10px] font-semibold text-zinc-400">Drag images to reorder on desktop. Use the arrow controls on touch devices.</div> : null}
        </div>
        {canEdit ? (
          <>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={handleUpload} />
            <button type="button" disabled={uploading || !school?.id} onClick={() => fileInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-3 py-1.5 text-xs font-semibold text-zinc-900 transition hover:bg-[#DDE8D2] disabled:cursor-not-allowed disabled:opacity-50"><Plus size={13} />{uploading ? 'Uploading…' : 'Add Images'}</button>
          </>
        ) : null}
      </div>
      {message ? <div className="mt-2 rounded-xl border border-zinc-200 bg-cream/70 px-3 py-2 text-[11px] font-semibold text-zinc-600">{message}</div> : null}
      {loading ? <div className="mt-3 text-xs font-semibold text-zinc-400">Loading school reference images…</div> : null}
      {!loading && !hasImages ? <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-cream/60 p-3 text-xs font-semibold text-zinc-400">No school reference images yet.</div> : null}
      {hasImages ? (
        <div className={`mt-3 grid gap-3 ${compact ? 'grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3'}`}>
          {images.map((image, index) => (
            <div
              key={image.id}
              draggable={canEdit && editingMetaId !== image.id}
              onDragStart={(event) => {
                setDraggedImageId(image.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', image.id);
              }}
              onDragEnd={() => setDraggedImageId(null)}
              onDragOver={(event) => { if (canEdit) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
              onDrop={(event) => {
                event.preventDefault();
                const draggedId = draggedImageId || event.dataTransfer.getData('text/plain');
                setDraggedImageId(null);
                reorderImage(draggedId, image.id);
              }}
              className={`overflow-hidden rounded-2xl border bg-cream/70 transition ${draggedImageId === image.id ? 'border-[#145C39] opacity-55' : 'border-zinc-200'}`}
            >
              <div className="relative bg-zinc-100">
                {image.signedUrl ? (
                  <button type="button" onClick={() => openStoredImage(image.id)} className="group block w-full text-left" title="Open image viewer">
                    <img src={image.signedUrl} alt={image.caption || 'School reference'} loading="lazy" className="h-36 w-full object-cover transition group-hover:scale-[1.015]" />
                    <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-zinc-950/70 px-2 py-1 text-[9px] font-bold text-white opacity-90"><Maximize2 size={10} /> View</span>
                  </button>
                ) : <div className="flex h-36 items-center justify-center bg-zinc-100 text-xs font-semibold text-zinc-400">Image unavailable</div>}
                {canEdit ? <div className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full border border-white/70 bg-white/90 px-2 py-1 text-[9px] font-bold text-zinc-600 shadow-sm"><GripVertical size={11} /> Drag</div> : null}
              </div>
              <div className="p-3">
                {editingMetaId === image.id ? (
                  <div className="space-y-2.5">
                    <div>
                      <div className="mb-1 text-[9px] font-black uppercase tracking-wide text-zinc-400">Title / Caption</div>
                      <input autoFocus value={captionDraft} onChange={(event) => setCaptionDraft(event.target.value)} className="w-full rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs font-semibold text-zinc-700 outline-none focus:border-[#AEBB9E]" placeholder="e.g. Staff parking lot" />
                    </div>
                    <div>
                      <div className="mb-1 text-[9px] font-black uppercase tracking-wide text-zinc-400">Category</div>
                      <select value={categoryDraft} onChange={(event) => setCategoryDraft(event.target.value)} className="w-full rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs font-semibold text-zinc-700 outline-none focus:border-[#AEBB9E]">
                        {SCHOOL_IMAGE_CATEGORIES.map(category => <option key={category.value} value={category.value}>{category.label}</option>)}
                      </select>
                    </div>
                    <div className="flex justify-end gap-1.5"><button type="button" onClick={() => { setEditingMetaId(null); setCaptionDraft(''); setCategoryDraft('other'); }} className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[10px] font-semibold text-zinc-600">Cancel</button><button type="button" onClick={() => saveMetadata(image)} className="rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[10px] font-semibold text-white">Save</button></div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="min-h-[1.25rem] text-xs font-semibold leading-4 text-zinc-800">{image.caption || 'School reference image'}</div>
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-[#C8D6BB] bg-[#EEF4E8] px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-[#145C39]"><Tag size={9} />{schoolImageCategoryLabel(image.image_type)}</div>
                      </div>
                      {canEdit && images.length > 1 ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <button type="button" disabled={index === 0} onClick={() => moveImage(image.id, -1)} className="rounded-lg border border-zinc-200 bg-white p-1 text-zinc-500 disabled:opacity-25" title="Move image earlier"><ChevronLeft size={13} /></button>
                          <button type="button" disabled={index === images.length - 1} onClick={() => moveImage(image.id, 1)} className="rounded-lg border border-zinc-200 bg-white p-1 text-zinc-500 disabled:opacity-25" title="Move image later"><ChevronRight size={13} /></button>
                        </div>
                      ) : null}
                    </div>
                    {canEdit ? <div className="mt-2.5 flex flex-wrap items-center gap-1.5"><button type="button" onClick={() => beginMetaEdit(image)} className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[10px] font-semibold text-zinc-600">Edit details</button><button type="button" onClick={() => removeImage(image)} className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-700">Remove</button></div> : null}
                  </>
                )}
              </div>
            </div>
          ))}
          {legacyImages.map((image, index) => (
            <div key={image.id || image.src || `legacy-${index}`} className="overflow-hidden rounded-2xl border border-zinc-200 bg-cream/70">
              <button type="button" onClick={() => openLegacyImage(image, index)} className="group relative block w-full bg-zinc-100 text-left">
                <img src={image.src} alt={image.caption || 'School reference'} loading="lazy" className="h-36 w-full object-cover transition group-hover:scale-[1.015]" />
                <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-zinc-950/70 px-2 py-1 text-[9px] font-bold text-white"><Maximize2 size={10} /> View</span>
              </button>
              <div className="p-3"><div className="text-xs font-semibold leading-4 text-zinc-700">{image.caption || 'School reference image'}</div><div className="mt-1.5 text-[9px] font-bold uppercase tracking-wide text-zinc-400">Legacy image</div></div>
            </div>
          ))}
        </div>
      ) : null}

      {currentViewerImage ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-zinc-950/80 p-3 backdrop-blur-sm sm:p-8" onClick={() => setViewerIndex(null)}>
          <div className="relative flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-[1.5rem] bg-zinc-950 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-white">
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{currentViewerImage.caption}</div>
                <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-white/55">{currentViewerImage.category}</div>
              </div>
              <button type="button" onClick={() => setViewerIndex(null)} className="rounded-full border border-white/15 bg-white/10 p-2 text-white transition hover:bg-white/20"><X size={18} /></button>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black p-2 sm:p-4">
              <img src={currentViewerImage.src} alt={currentViewerImage.caption} className="max-h-[78vh] max-w-full object-contain" />
              {viewerImages.length > 1 ? (
                <>
                  <button type="button" onClick={() => shiftViewer(-1)} className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full border border-white/15 bg-zinc-950/65 p-2.5 text-white shadow-lg transition hover:bg-zinc-900"><ChevronLeft size={22} /></button>
                  <button type="button" onClick={() => shiftViewer(1)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full border border-white/15 bg-zinc-950/65 p-2.5 text-white shadow-lg transition hover:bg-zinc-900"><ChevronRight size={22} /></button>
                </>
              ) : null}
            </div>
            {viewerImages.length > 1 ? <div className="border-t border-white/10 px-4 py-2 text-center text-[10px] font-semibold text-white/50">{viewerIndex + 1} of {viewerImages.length}</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SchoolHistoryPanel({ school, onClickEvent, onEdit, onMerge, compact = false, scrollable = false }) {
  if (!school) {
    return (
      <div className="rounded-3xl border border-dashed border-zinc-200 bg-white/60 p-6 text-sm text-zinc-500">
        Select a school to view its schedule history.
      </div>
    );
  }

  const grouped = school.history.reduce((acc, event) => {
    if (!event || !event.date) return acc;
    const season = getSeasonLabel(event.date);
    acc[season] ||= [];
    acc[season].push(event);
    return acc;
  }, {});
  const seasons = ['Spring 2025', 'Fall 2025', 'Spring 2026', 'Fall 2026'];

  const addressLine = [school.address, [school.city, school.stateZip].filter(Boolean).join(', ')].filter(Boolean).join('\n');
  const schoolNoteHistory = getNoteHistory(school.noteAttribution);
  const visiblePlainSchoolNotes = getVisiblePlainSchoolNotes(school.notes);
  const plainSchoolNoteCount = countPlainSchoolNoteBlocks(visiblePlainSchoolNotes);
  const totalSchoolNoteCount = schoolNoteHistory.length + plainSchoolNoteCount;

  return (
    <section className={`${compact ? 'rounded-2xl p-0' : `rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm ${scrollable ? 'max-h-[1000px] overflow-y-auto overscroll-contain pr-2' : ''}`}`}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            {school.irm ? <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">IRM {school.irm}</Pill> : <Pill className="border-zinc-200 bg-white text-zinc-600">No IRM</Pill>}
            {school.mergedFrom?.length ? <Pill className="border-zinc-200 bg-white text-zinc-600">{school.mergedFrom.length} merged</Pill> : null}
            {school.noFallSchedulingFall2026 ? <Pill className="border-slate-200 bg-slate-50 text-slate-700">No Fall Scheduling</Pill> : null}
          </div>
          <h2 className="mt-3 text-xl font-semibold text-zinc-950">{school.name}</h2>
          <p className="mt-1 text-sm text-zinc-600">School history page: address, primary contact, school notes, picture day history, photographers, and future scheduling status.</p>
          {school.mergedFrom?.length ? <p className="mt-1 text-xs text-zinc-500">Merged with: {school.mergedFrom.join(', ')}</p> : null}
        </div>

        {(onEdit || onMerge) ? (
          <div className="rounded-3xl border border-zinc-200 bg-white/80 p-3 shadow-sm lg:min-w-[190px]">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">School Actions</div>
            <div className="grid gap-2">
              {onEdit ? <button type="button" onClick={() => onEdit(school)} className="rounded-2xl bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5">Edit School</button> : null}
              {onMerge ? <button type="button" onClick={() => onMerge(school)} className="rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/80 px-4 py-2.5 text-sm font-semibold text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]">Merge School</button> : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className={`${compact ? 'mt-4 grid gap-3' : 'mt-5 grid gap-3 md:grid-cols-2'}`}>
        <div className="rounded-2xl border border-zinc-200 bg-white/70 p-3 text-xs text-zinc-600">
          <div className="text-sm font-semibold text-zinc-800">Address</div>
          <div className="mt-1 whitespace-pre-wrap leading-5">{addressLine || '—'}</div>
          {school.address ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([school.address, school.city, school.stateZip].filter(Boolean).join('\n'))}`} target="_blank" rel="noreferrer" className="mt-2 inline-flex rounded-xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-2.5 py-1.5 text-xs font-semibold text-zinc-900 transition hover:bg-[#DDE8D2]">Maps</a> : null}
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white/70 p-3 text-xs text-zinc-600">
          <div className="text-sm font-semibold text-zinc-800">Primary Contact</div>
          <div className="mt-1 text-sm font-medium text-zinc-700">{[school.contactFirst, school.contactLast].filter(Boolean).join('\n') || '—'}</div>
          {school.contactTitle ? <div className="mt-0.5 text-xs text-zinc-500">{school.contactTitle}</div> : null}
          {school.contactPhone ? <div className="mt-1">{school.contactPhone}</div> : null}
          {school.contactEmail ? <div className="break-words">{school.contactEmail}</div> : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {school.contactPhone ? <a href={`tel:${school.contactPhone}`} className="rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800">Call</a> : null}
            {school.contactEmail ? <a href={`mailto:${school.contactEmail}`} className="rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800">Email</a> : null}
          </div>
          {[school.secondaryContactFirst, school.secondaryContactLast, school.secondaryContactEmail, school.secondaryContactTitle].some(Boolean) ? (
            <div className="mt-4 border-t border-zinc-200 pt-3">
              <div className="text-sm font-semibold text-zinc-800">Secondary Contact</div>
              <div className="mt-1 text-sm font-medium text-zinc-700">{[school.secondaryContactFirst, school.secondaryContactLast].filter(Boolean).join('\n') || '—'}</div>
              {school.secondaryContactTitle ? <div className="mt-0.5 text-xs text-zinc-500">{school.secondaryContactTitle}</div> : null}
              {school.secondaryContactEmail ? <div className="break-words">{school.secondaryContactEmail}</div> : null}
              {school.secondaryContactEmail ? <a href={`mailto:${school.secondaryContactEmail}`} className="mt-2 inline-flex rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800">Email</a> : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-3 max-w-4xl rounded-2xl border border-zinc-200 bg-white/70 p-3 text-xs text-zinc-600">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-zinc-800">School Notes ({totalSchoolNoteCount})</div>
          {onEdit ? <button type="button" onClick={() => onEdit(school)} className="rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800 shadow-sm transition hover:bg-cream">Add Note</button> : null}
        </div>
        <div className="mt-3">
          <NoteHistoryList entries={schoolNoteHistory} />
        </div>
        {visiblePlainSchoolNotes ? (
          <div className="mt-4 rounded-2xl border border-zinc-200 bg-cream/70 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{getPlainSchoolNoteLabel(visiblePlainSchoolNotes)}</div>
            <LinkifiedText text={visiblePlainSchoolNotes} className="mt-2 text-sm leading-6 text-zinc-700" />
          </div>
        ) : null}
      </div>

      <div className="mt-3">
        <SchoolImagesSection school={school} canEdit={Boolean(onEdit)} compact={compact} />
      </div>

      <div className={`${compact ? 'mt-4 grid gap-3 sm:grid-cols-2' : 'mt-5 grid gap-3 md:grid-cols-4'}`}>
        {seasons.map(season => {
          const events = grouped[season] || [];
          return (
            <div key={season} className="rounded-2xl border border-zinc-200 bg-cream/80 p-3">
              <div className="mb-2 text-sm font-semibold text-zinc-800">{season}</div>
              {events.length ? (
                <div className="space-y-2">
                  {events.map(event => (
                    <button key={event.id} onClick={() => onClickEvent(event)} className="w-full rounded-xl border border-zinc-200 bg-white/80 p-2 text-left text-xs transition hover:bg-white hover:shadow-sm">
                      <div className="font-semibold text-zinc-900">{formatDate(event.date)}</div>
                      <div className="mt-1 text-zinc-600">{event.title}</div>
                      <div className="mt-1 text-zinc-500">Assigned: {formatPrimaryPhotographerList(getCurrentSchedulePhotographersForWholeEvent(event), '—', event)}</div>
                    </button>
                  ))}
                </div>
              ) : <div className="text-xs text-zinc-400">No imported records yet.</div>}
            </div>
          );
        })}
      </div>

      <div className="mt-4 rounded-2xl border border-zinc-200 bg-white/70 p-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800"><History size={16} /> Photographer History</div>
        <div className={`${compact ? 'mt-3 grid gap-2 sm:grid-cols-2' : 'mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3'}`}>
          {getSchoolPhotographerHistory(school.history).length ? getSchoolPhotographerHistory(school.history).map(item => (
            <div key={item.name} className="rounded-2xl border border-zinc-100 bg-cream/70 p-3 text-sm">
              <div className="font-semibold text-zinc-900">{item.name}</div>
              <div className="mt-1 text-xs text-zinc-500">{item.count} historical assignment{item.count === 1 ? '' : 's'}</div>
              {item.lastDate ? <div className="mt-2 text-xs text-zinc-600">Last: {shortDate(item.lastDate)} · {item.lastTitle}</div> : null}
            </div>
          )) : <div className="text-xs text-zinc-400">No photographer history imported yet.</div>}
        </div>
      </div>

      <div className="mt-3 rounded-2xl border border-zinc-200 bg-white/70 p-3 text-sm text-zinc-600">
        <div className="flex items-center gap-2 font-semibold text-zinc-800"><Pencil size={16} /> Picture Day Info History</div>
        {getPictureDayInfoHistory(school.history).length ? (
          <div className="mt-3 space-y-2">
            {getPictureDayInfoHistory(school.history).map(event => (
              <button key={`picture-info-${event.id}`} type="button" onClick={() => onClickEvent(event)} className="w-full rounded-2xl border border-zinc-200 bg-cream/70 p-3 text-left transition hover:bg-white hover:shadow-sm">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-zinc-900">Picture Day Info — {event.season}</span>
                  <span className="text-zinc-400">•</span>
                  <span className="text-zinc-500">{shortDate(event.date)}</span>
                  <span className="rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-zinc-500">{event.type}</span>
                </div>
                <div className="mt-1 text-xs font-medium text-zinc-700">{event.title}</div>
                <PictureDayNoteGroups attribution={event.noteAttribution} notes={event.notes} eventDate={event.date} plainNote={<div className="mt-3 whitespace-pre-wrap text-sm leading-5 text-zinc-600">{event.notes}</div>} />
              </button>
            ))}
          </div>
        ) : <div className="mt-2 text-xs text-zinc-400">No picture day info imported yet.</div>}
      </div>

    </section>
  );
}

function SchedulingModal({ school, photographers, assistants, events = [], onClose, onSave, defaultDate = null, season = 'Fall 2026' }) {
  const isSpring2027 = season === 'Spring 2027';
  const seasonStart = isSpring2027 ? '2027-01-01' : '2026-08-01';
  const seasonEnd = isSpring2027 ? '2027-06-30' : '2026-12-31';
  const seasonDefaultDate = isSpring2027 ? '2027-01-01' : '2026-09-01';
  const initialDate = defaultDate && defaultDate >= seasonStart && defaultDate <= seasonEnd ? defaultDate : seasonDefaultDate;
  const pictureDayType = isSpring2027 ? 'Spring Picture Day' : 'Fall Picture Day';
  const seasonName = isSpring2027 ? 'Spring' : 'Fall';
  const referenceLabel = isSpring2027 ? 'Spring 2026' : 'Fall 2025';
  const [date, setDate] = useState(initialDate);
  const [isTwoDay, setIsTwoDay] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [arrivalTime, setArrivalTime] = useState('');
  const [startTime, setStartTime] = useState('');
  const [selectedPhotographers, setSelectedPhotographers] = useState([]);
  const [selectedAssistants, setSelectedAssistants] = useState([]);
  const [requiredPhotographers, setRequiredPhotographers] = useState(1);
  const [requiredAssistants, setRequiredAssistants] = useState(0);
  const [noAssistant, setNoAssistant] = useState(false);
  const [notes, setNotes] = useState('');

  if (!school) return null;

  const toggleName = (name, setter) => {
    setter(prev => prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]);
  };

  const saveSchedule = async () => {
    const event = {
      id: `${date.slice(0, 4)}-${school.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`,
      date,
      endDate: isTwoDay ? (endDate || addDays(date, 1)) : null,
      title: `${school.name} ${seasonName} Picture Day`,
      canonicalSchool: school.name,
      type: pictureDayType,
      status: selectedPhotographers.length >= (Number(requiredPhotographers) || 1) ? 'Scheduled' : 'Needs Photographers Assigned',
      photographers: selectedPhotographers,
      assistants: noAssistant ? [] : selectedAssistants,
      requiredPhotographers: Number(requiredPhotographers) || 1,
      requiredAssistants: noAssistant ? 0 : Number(requiredAssistants) || 0,
      noAssistant,
      features: [],
      irm: school.irm || null,
      arrivalTime: arrivalTime || '',
      time: startTime || 'TBD',
      notes: notes || 'Scheduled from Carrie View. Details can be refined later.',
      rainInfo: '',
      history: school.lastEvent ? `${referenceLabel} reference: ${formatDate(school.lastEvent.date)} — ${school.lastEvent.title}. Assigned photographers: ${school.lastEvent.photographers?.join(', ') || '—'}.` : 'Created from Carrie View.',
    };
    const result = await onSave(event);
    if (result) {
      onClose();
    }
  };

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 bg-zinc-950/30 p-4 backdrop-blur-sm" onClick={onClose}>
        <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="mx-auto mt-2 max-h-[95vh] max-w-3xl overflow-hidden rounded-[2rem] bg-cream shadow-2xl sm:mt-8">
          <div className="border-b border-zinc-200 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">Schedule {season}</Pill>
                <h2 className="mt-3 text-2xl font-semibold text-zinc-950">{school.name}</h2>
                <p className="mt-1 text-sm text-zinc-600">Pick a date and assign the team. This saves locally in the prototype for now.</p>
              </div>
              <button onClick={onClose} className="rounded-full bg-white p-2 text-zinc-500 hover:text-zinc-900"><X size={18} /></button>
            </div>
          </div>

          <div className="max-h-[72vh] space-y-4 overflow-auto p-5">
            <div className="grid gap-4 md:grid-cols-2">
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{season} First Date</div>
                <input type="date" min={seasonStart} max={seasonEnd} value={date} onChange={(e) => { setDate(e.target.value); if (isTwoDay && (!endDate || endDate < e.target.value)) setEndDate(addDays(e.target.value, 1)); }} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">End Date</div>
                  <button type="button" onClick={() => { const next = !isTwoDay; setIsTwoDay(next); if (next && !endDate) setEndDate(addDays(date, 1)); }} className={`rounded-full border px-3 py-1 text-xs font-semibold ${isTwoDay ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700'}`}>{isTwoDay ? 'Multi-day' : 'One-day'}</button>
                </div>
                <input type="date" min={seasonStart} max={seasonEnd} disabled={!isTwoDay} value={isTwoDay ? (endDate || addDays(date, 1)) : ''} onChange={(e) => setEndDate(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4 disabled:bg-zinc-100 disabled:text-zinc-400" />
              </label>
              <EventTimeInput label="Arrival Time" value={arrivalTime} onChange={setArrivalTime} />
              <EventTimeInput label="Start Time" value={startTime} onChange={setStartTime} />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{referenceLabel} Reference</div>
                <div className="mt-2 text-sm text-zinc-800">{school.lastEvent ? `${formatDate(school.lastEvent.date)} — ${school.lastEvent.title}` : `No matched ${referenceLabel} reference yet.`}</div>
                <div className="mt-1 text-xs text-zinc-500">Assigned: {formatPrimaryPhotographerList(school.lastEvent?.photographers || [], '—', school.lastEvent)}</div>
              </div>
            </div>

            <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <h3 className="text-sm font-semibold text-zinc-900">Required Staffing</h3>
              <p className="mt-1 text-xs text-zinc-500">Set how many people this event needs, even if you are not assigning every person yet.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="rounded-2xl border border-zinc-200 bg-white p-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Photographers Required</div>
                  <select value={requiredPhotographers} onChange={(e) => setRequiredPhotographers(Number(e.target.value))} className="mt-2 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold outline-none">
                    {[1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
                  </select>
                </label>
                <label className="rounded-2xl border border-zinc-200 bg-white p-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Assistants Needed</div>
                  <select value={noAssistant ? 0 : requiredAssistants} onChange={(e) => { const count = Number(e.target.value); setRequiredAssistants(count); setNoAssistant(count === 0); if (count === 0) setSelectedAssistants([]); }} className="mt-2 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold outline-none">
                    {[0,1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
                  </select>
                </label>
              </div>
            </section>

            <PhotographerAssignmentPicker photographers={photographers} selectedPhotographers={selectedPhotographers} setSelectedPhotographers={setSelectedPhotographers} events={events} date={date} schoolName={school.name} />

            <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <h3 className="text-sm font-semibold text-zinc-900">Assistants</h3>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => { setNoAssistant(true); setSelectedAssistants([]); }} className={`rounded-full border px-3 py-2 text-sm transition ${noAssistant ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>No Assistant</button>
                {assistants.map(name => (
                  <button key={name} type="button" onClick={() => { setNoAssistant(false); toggleName(name, setSelectedAssistants); }} className={`rounded-full border px-3 py-2 text-sm transition ${!noAssistant && selectedAssistants.includes(name) ? 'border-[#AEBB9E] bg-[#DDE8D2] text-zinc-900' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>{name}</button>
                ))}
              </div>
            </section>

            <label className="block rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Picture Day Info</div>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} placeholder="Optional info for this specific picture day/shoot..." className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-200 p-5">
            <button type="button" onClick={onClose} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-700">Cancel</button>
            <button type="button" onClick={saveSchedule} className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm">Save Schedule</button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}


function AddEventModal({ photographers, assistants, events = [], schools = [], onClose, onSave, defaultDate = todayKey(), sourceLabel = 'prototype', initialEvent = null, authEmail = '', canEditNotes = false }) {
  const isDuplicate = Boolean(initialEvent && sourceLabel === 'Duplicate Event' && !initialEvent?.supabaseId);
  const isEditing = Boolean(initialEvent?.supabaseId);
  const [date, setDate] = useState(initialEvent?.date || defaultDate);
  const [isTwoDay, setIsTwoDay] = useState(Boolean(initialEvent?.endDate && initialEvent.endDate !== initialEvent.date));
  const [endDate, setEndDate] = useState(initialEvent?.endDate || '');
  // Duplicates start with unconfirmed times, even when their notes are copied.
  const [arrivalTime, setArrivalTime] = useState(isDuplicate ? '' : getSavedEventTime(initialEvent?.arrivalTime));
  const [startTime, setStartTime] = useState(isDuplicate ? '' : getSavedEventTime(initialEvent?.time));
  const [title, setTitle] = useState(initialEvent?.title || '');
  const [schoolName, setSchoolName] = useState(initialEvent?.canonicalSchool || '');
  const [eventType, setEventType] = useState(initialEvent?.type || 'Fall Picture Day');
  const isTimeOff = eventType === 'Time Off';
  const isPersonalAppointment = eventType === 'Personal Appointment';
  const isSchoolHoliday = eventType === 'School Holiday Calendar';
  const isInternalBlockingEvent = isTimeOff || isPersonalAppointment || isSchoolHoliday;
  const allowsInternalPhotographerAssignment = isTimeOff || isPersonalAppointment;
  const [selectedPhotographers, setSelectedPhotographers] = useState(isDuplicate ? [] : explicitCurrentPhotographerAssignments(initialEvent?.photographers || [], photographers));
  const [selectedAssistants, setSelectedAssistants] = useState(isDuplicate ? [] : (initialEvent?.assistants || []));
  const [dayAssignments, setDayAssignments] = useState(() => {
    if (isDuplicate) return {};
    const start = initialEvent?.date || defaultDate;
    const end = initialEvent?.endDate || initialEvent?.date || defaultDate;
    return normalizeScheduleLiveDayAssignmentsForDates(initialEvent || {}, getEventDateKeys({ date: start, endDate: end }));
  });
  const [requiredPhotographers, setRequiredPhotographers] = useState(getRequiredPhotographerCount(initialEvent || { title: initialEvent?.title || '' }));
  const [requiredAssistants, setRequiredAssistants] = useState(getRequiredAssistantCount(initialEvent || { title: initialEvent?.title || '' }));
  const [noAssistant, setNoAssistant] = useState(Boolean(initialEvent?.noAssistant));
  const [notes, setNotes] = useState(initialEvent?.notes || '');
  const [newNote, setNewNote] = useState('');
  const [noteAttribution, setNoteAttribution] = useState(() => isDuplicate ? copyPictureDayNoteAttribution(initialEvent) : (initialEvent?.noteAttribution || null));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const canonicalSchoolOptions = useMemo(() => {
    const sourceSchools = (schools && schools.length ? schools : SCHOOLS).filter(Boolean);
    return sourceSchools
      .filter(school => school.active !== false && !school.mergedInto)
      .map(school => school.name)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }, [schools]);
  const schoolOptions = canonicalSchoolOptions;
  const matchedSchool = useMemo(() => resolveSchoolListMatch(schoolName, (schools && schools.length ? schools : SCHOOLS)) || null, [schoolName, schools]);
  const assignmentDates = useMemo(() => getEventDateKeys({ date, endDate: isTwoDay ? (endDate || addDays(date, 1)) : date }), [date, endDate, isTwoDay]);

  useEffect(() => {
    if (!isTwoDay) return;
    setDayAssignments(prev => {
      const next = {};
      assignmentDates.forEach(day => {
        const existing = prev?.[day] || {};
        next[day] = {
          photographers: uniqueCanonicalPhotographers(existing.photographers || []),
          assistants: Array.isArray(existing.assistants) ? existing.assistants.filter(Boolean) : []
        };
      });
      return next;
    });
  }, [isTwoDay, assignmentDates.join('|')]);

  const toggleName = (name, setter) => setter(prev => prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]);
  const toggleDayAssignmentName = (day, key, name) => {
    setDayAssignments(prev => {
      const current = prev?.[day] || { photographers: [], assistants: [] };
      const list = key === 'photographers' ? uniqueCanonicalPhotographers(current.photographers || []) : (current.assistants || []).filter(Boolean);
      const cleanName = key === 'photographers' ? canonicalPhotographerName(name) : name;
      const nextList = list.includes(cleanName) ? list.filter(item => item !== cleanName) : [...list, cleanName];
      return { ...prev, [day]: { ...current, [key]: nextList } };
    });
  };
  const enableAssistantSlot = () => {
    setNoAssistant(false);
    setRequiredAssistants(current => Math.max(1, Number(current) || 0));
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError('');

    const cleanName = isInternalBlockingEvent ? '' : schoolName.trim();
    const cleanTitle = title.trim() || (cleanName ? `${cleanName} ${eventType}` : eventType);
    const cleanEndDate = isTwoDay ? (endDate || addDays(date, 1)) : '';
    if (isTwoDay && cleanEndDate < date) {
      setError('End date must be the same as or after the first date.');
      setSaving(false);
      return;
    }
    const cleanAssignmentDates = getEventDateKeys({ date, endDate: cleanEndDate || date });
    const titleMatchedPhotographer = allowsInternalPhotographerAssignment
      ? findPhotographerMentionedInTitle(cleanTitle, photographers)
      : '';
    const cleanDayAssignments = isTwoDay ? cleanAssignmentDates.reduce((map, day) => {
      const current = dayAssignments?.[day] || {};
      const currentPhotographers = uniqueCanonicalPhotographers(current.photographers || []);
      map[day] = {
        photographers: currentPhotographers.length
          ? currentPhotographers
          : (titleMatchedPhotographer ? [titleMatchedPhotographer] : []),
        assistants: Array.isArray(current.assistants) ? current.assistants.filter(Boolean) : []
      };
      return map;
    }, {}) : {};
    const cleanSelectedPhotographers = selectedPhotographers.length
      ? selectedPhotographers
      : (titleMatchedPhotographer ? [titleMatchedPhotographer] : []);
    const multiDayMeetsRequirement = isTwoDay ? cleanAssignmentDates.every(day => (cleanDayAssignments[day]?.photographers || []).length >= (Number(requiredPhotographers) || 1)) : false;
    const event = {
      id: isDuplicate ? `custom-${Date.now()}` : (initialEvent?.id || `custom-${Date.now()}`),
      supabaseId: isDuplicate ? undefined : initialEvent?.supabaseId,
      date,
      endDate: cleanEndDate || null,
      title: cleanTitle,
      canonicalSchool: matchedSchool?.name || cleanName || '',
      schoolId: isInternalBlockingEvent ? null : (matchedSchool?.id || null),
      type: eventType,
      status: isInternalBlockingEvent ? 'Scheduled' : (isTwoDay ? (multiDayMeetsRequirement ? 'Scheduled' : 'Needs Photographers Assigned') : (selectedPhotographers.length >= (Number(requiredPhotographers) || 1) ? 'Scheduled' : 'Needs Photographers Assigned')),
      photographers: isSchoolHoliday ? [] : (isTwoDay ? [] : cleanSelectedPhotographers),
      assistants: isTwoDay || isInternalBlockingEvent || noAssistant ? [] : selectedAssistants,
      scheduleLiveDayAssignments: isSchoolHoliday ? {} : (isTwoDay ? cleanDayAssignments : {}),
      requiredPhotographers: isInternalBlockingEvent ? 0 : (Number(requiredPhotographers) || 1),
      requiredAssistants: isInternalBlockingEvent || noAssistant ? 0 : (Number(requiredAssistants) || 0),
      noAssistant: isInternalBlockingEvent ? true : noAssistant,
      features: [],
      irm: isInternalBlockingEvent ? null : (matchedSchool?.irm || null),
      arrivalTime: isInternalBlockingEvent ? '' : (arrivalTime || ''),
      time: isInternalBlockingEvent ? 'TBD' : (startTime || 'TBD'),
      notes: notes || '',
      newNote: newNote.trim(),
      noteAttribution,
      rainInfo: '',
      history: isDuplicate
        ? [stripInternalEventMeta(initialEvent?.history || ''), `Duplicated from ${initialEvent?.title || 'event'} on ${formatDate(todayKey())}.`].filter(Boolean).join('\n\n')
        : isEditing
          ? (initialEvent?.history || '')
          : isTimeOff
            ? 'Created from Add Event as Time Off.'
            : isPersonalAppointment
              ? 'Created from Add Event as Personal Appointment.'
              : isSchoolHoliday
                ? 'Created from Add Event as School Holiday Calendar.'
                : matchedSchool
                ? 'Created from Add Event using an existing school/account.'
                : cleanName
                  ? 'Created from Add Event using a school/account name not yet in School List.'
                  : 'Created from Add Event without a school/account association.',
      source: isDuplicate ? 'manual_app' : (initialEvent?.source || 'manual_app'),
      sourceEventId: isDuplicate ? null : (initialEvent?.sourceEventId || null),
      duplicatedFromEventId: isDuplicate ? (initialEvent?.duplicatedFromEventId || initialEvent?.supabaseId || initialEvent?.id || null) : null
    };
    const result = await onSave(event);
    if (result) {
      onClose();
    } else {
      setError('This event did not save to Supabase. Please make sure you are logged in and try again.');
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-zinc-950/30 p-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm sm:p-4" onClick={onClose}>
        <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="my-1 flex max-h-[calc(100dvh-0.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-[2rem] bg-cream shadow-2xl sm:my-8 sm:max-h-[calc(100vh-4rem)]">
          <div className="shrink-0 border-b border-zinc-200 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">{isDuplicate ? "Duplicate Event" : isEditing ? "Edit Event" : "Add Event"}</Pill>
                <h2 className="mt-3 text-2xl font-semibold text-zinc-950">{isDuplicate ? "Duplicate event" : isEditing ? "Edit event" : "Create an event"}</h2>
                <p className="mt-1 text-sm text-zinc-600">{isDuplicate ? "Review the copied details and date/type. Arrival and start times must be entered manually for this new event." : "Optionally associate this event with a school/account, or leave it blank for internal/special events."}</p>
              </div>
              <button onClick={onClose} className="rounded-full bg-white p-2 text-zinc-500 hover:text-zinc-900"><X size={18} /></button>
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 pb-28">
            {error ? <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">{error}</div> : null}
            <div className="grid gap-4 md:grid-cols-2">
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">First Date</div>
                <input type="date" value={date} onChange={(e) => { setDate(e.target.value); if (isTwoDay && (!endDate || endDate < e.target.value)) setEndDate(addDays(e.target.value, 1)); }} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">End Date</div>
                  <button type="button" onClick={() => { const next = !isTwoDay; setIsTwoDay(next); if (next && !endDate) setEndDate(addDays(date, 1)); }} className={`rounded-full border px-3 py-1 text-xs font-semibold ${isTwoDay ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700'}`}>{isTwoDay ? 'Multi-day' : 'One-day'}</button>
                </div>
                <input type="date" disabled={!isTwoDay} value={isTwoDay ? (endDate || addDays(date, 1)) : ''} onChange={(e) => setEndDate(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4 disabled:bg-zinc-100 disabled:text-zinc-400" />
              </label>
              {!isInternalBlockingEvent ? (
                <>
                  <EventTimeInput label="Arrival Time" value={arrivalTime} onChange={setArrivalTime} />
                  <EventTimeInput label="Start Time" value={startTime} onChange={setStartTime} />
                </>
              ) : null}
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4 md:col-span-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Event Type</div>
                <select value={eventType} onChange={(e) => setEventType(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4">
                  {Object.keys(TYPE_COLORS).map(type => <option key={type} value={type}>{type}</option>)}
                </select>
              </label>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {!isInternalBlockingEvent ? (
                <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Associated School / Account</div>
                  <input
                    list="school-account-options"
                    value={schoolName}
                    onChange={(e) => { setSchoolName(e.target.value); setError(''); }}
                    placeholder="Optional — select or type school/account name"
                    className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4"
                  />
                  <datalist id="school-account-options">
                    {schoolOptions.map(name => <option key={name} value={name} />)}
                  </datalist>
                  <div className="mt-2 text-xs text-zinc-500">Optional. If left blank, this event will not appear on a School List page.</div>
                </label>
              ) : null}
              <label className={`rounded-3xl border border-zinc-200 bg-white/70 p-4 ${isInternalBlockingEvent ? 'md:col-span-2' : ''}`}>
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Title</div>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isTimeOff ? "Example: Beth PTO" : isPersonalAppointment ? "Example: Matt dentist appointment" : isSchoolHoliday ? "Example: Winter Recess" : "Optional — auto-fills if blank"} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
                {!isInternalBlockingEvent && matchedSchool?.irm ? <div className="mt-2"><Pill className="border-amber-200 bg-amber-50 text-amber-900">IRM {matchedSchool.irm}</Pill></div> : null}
              </label>
            </div>
            {allowsInternalPhotographerAssignment ? (
              <PhotographerAssignmentPicker photographers={photographers} selectedPhotographers={selectedPhotographers} setSelectedPhotographers={setSelectedPhotographers} events={events} date={date} schoolName={title || eventType} markPrimary={shouldMarkPrimaryPhotographer(eventType)} />
            ) : null}
            {!isInternalBlockingEvent ? (
              <>
                <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                  <h3 className="text-sm font-semibold text-zinc-900">Required Staffing</h3>
                  <p className="mt-1 text-xs text-zinc-500">Set how many people this event needs, even if you are not assigning every person yet.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="rounded-2xl border border-zinc-200 bg-white p-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Photographers Required</div>
                      <select value={requiredPhotographers} onChange={(e) => setRequiredPhotographers(Number(e.target.value))} className="mt-2 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold outline-none">
                        {[1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
                      </select>
                    </label>
                    <label className="rounded-2xl border border-zinc-200 bg-white p-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Assistants Needed</div>
                      <select value={noAssistant ? 0 : requiredAssistants} onChange={(e) => { const count = Number(e.target.value); setRequiredAssistants(count); setNoAssistant(count === 0); if (count === 0) setSelectedAssistants([]); }} className="mt-2 w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold outline-none">
                        {[0,1,2,3,4,5,6].map(count => <option key={count} value={count}>{count}</option>)}
                      </select>
                    </label>
                  </div>
                </section>

                {isTwoDay ? (
                  <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                    <h3 className="text-sm font-semibold text-zinc-900">Per-Day Staffing</h3>
                    <p className="mt-1 text-xs text-zinc-500">Multi-day events can have different photographers and assistants on each date. These assignments are shared with Schedule Live.</p>
                    <div className="mt-3 space-y-3">
                      {assignmentDates.map(day => {
                        const assignedPhotogs = uniqueCanonicalPhotographers(dayAssignments?.[day]?.photographers || []);
                        const assignedAssts = Array.isArray(dayAssignments?.[day]?.assistants) ? dayAssignments[day].assistants.filter(Boolean) : [];
                        return (
                          <div key={day} className="rounded-2xl border border-zinc-200 bg-white p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-sm font-black text-zinc-900">{formatDate(day)}</div>
                              <Pill className={assignedPhotogs.length >= (Number(requiredPhotographers) || 1) ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-700'}>{assignedPhotogs.length}/{Number(requiredPhotographers) || 1} photogs</Pill>
                            </div>
                            <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">Photographers</div>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {photographers.map(name => {
                                const clean = canonicalPhotographerName(name);
                                const isPrimary = shouldMarkPrimaryPhotographer(eventType) && assignedPhotogs[0] === clean;
                                return <button key={`${day}-photog-${clean}`} type="button" onClick={() => toggleDayAssignmentName(day, 'photographers', clean)} className={`rounded-full border px-3 py-2 text-sm transition ${assignedPhotogs.includes(clean) ? 'border-[#AEBB9E] bg-[#DDE8D2] text-zinc-900' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>{isPrimary ? `${clean}*` : clean}</button>;
                              })}
                            </div>
                            {noAssistant || (Number(requiredAssistants) || 0) <= 0 ? (
                              <div className="mt-3 flex flex-col gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 p-3 sm:flex-row sm:items-center sm:justify-between"><div><div className="text-sm font-semibold text-zinc-600">No assistant is currently required.</div><div className="mt-0.5 text-xs font-medium text-zinc-400">Need to assign one? Scheduler can open the first assistant slot for you.</div></div><button type="button" onClick={enableAssistantSlot} className="shrink-0 rounded-xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-3 py-2 text-xs font-black text-zinc-800 transition hover:bg-[#DDE8D2]">+ Add an Assistant</button></div>
                            ) : (
                              <>
                                <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">Assistants</div>
                                <div className="mt-2 flex flex-wrap gap-2">
                                  {assistants.map(name => <button key={`${day}-asst-${name}`} type="button" onClick={() => toggleDayAssignmentName(day, 'assistants', name)} className={`rounded-full border px-3 py-2 text-sm transition ${assignedAssts.includes(name) ? 'border-[#AEBB9E] bg-[#DDE8D2]/70 text-zinc-900' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>{name}</button>)}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : (
                  <>
                    <PhotographerAssignmentPicker photographers={photographers} selectedPhotographers={selectedPhotographers} setSelectedPhotographers={setSelectedPhotographers} events={events} date={date} schoolName={schoolName} markPrimary={shouldMarkPrimaryPhotographer(eventType)} />
                    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                      <h3 className="text-sm font-semibold text-zinc-900">Assistants</h3>
                      {noAssistant || (Number(requiredAssistants) || 0) <= 0 ? (
                        <div className="mt-3 flex flex-col gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 p-3 sm:flex-row sm:items-center sm:justify-between"><div><div className="text-sm font-semibold text-zinc-600">No assistant is currently required.</div><div className="mt-0.5 text-xs font-medium text-zinc-400">Need to assign one? Scheduler can open the first assistant slot for you.</div></div><button type="button" onClick={enableAssistantSlot} className="shrink-0 rounded-xl border border-[#AEBB9E] bg-[#DDE8D2]/70 px-3 py-2 text-xs font-black text-zinc-800 transition hover:bg-[#DDE8D2]">+ Add an Assistant</button></div>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {assistants.map(name => <button key={name} type="button" onClick={() => { setNoAssistant(false); toggleName(name, setSelectedAssistants); }} className={`rounded-full border px-3 py-2 text-sm transition ${!noAssistant && selectedAssistants.includes(name) ? 'border-[#AEBB9E] bg-[#DDE8D2] text-zinc-900' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>{name}</button>)}
                        </div>
                      )}
                    </section>
                  </>
                )}
              </>
            ) : null}
            <label className="block rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{isTimeOff ? 'Time Off Notes' : isPersonalAppointment ? 'Personal Appointment Notes' : isSchoolHoliday ? 'School Holiday Notes' : 'Add New Picture Day Note'}</div>
              <textarea value={newNote} onChange={(e) => setNewNote(e.target.value)} rows={4} placeholder={isTimeOff ? 'Optional details about this time off.' : isPersonalAppointment ? 'Optional details about this personal appointment.' : isSchoolHoliday ? 'Optional details about this school holiday or recess.' : 'Add a new picture day note. Admins can edit prior note entries if details change.'} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
            </label>
            <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{isSchoolHoliday ? 'School Holiday Notes' : 'Picture Day Notes'} ({getNoteHistory(noteAttribution).length + (String(notes || '').trim() ? 1 : 0)})</div>
                {canEditNotes ? <Pill className="border-[#AEBB9E] bg-[#DDE8D2]/70 text-zinc-800">Admin note editing enabled</Pill> : null}
              </div>
              <PictureDayNoteGroups attribution={noteAttribution} notes={notes} eventDate={date} isSchoolHoliday={isSchoolHoliday} canEdit={canEditNotes} onEditNote={(noteId, text) => setNoteAttribution(prev => editNoteHistory(prev, noteId, authEmail, text))} plainNote={
                <div className="mt-4 rounded-2xl border border-zinc-200 bg-white/70 p-3">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Existing Picture Day Info</div>
                  {canEditNotes ? (
                    <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={8} className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 text-zinc-800 outline-none focus:border-[#AEBB9E]" />
                  ) : (
                    <LinkifiedText text={notes} className="text-sm leading-6 text-zinc-700" />
                  )}
                </div>
              } />
            </section>
          </div>
          <div className="sticky bottom-0 z-30 flex shrink-0 justify-end gap-2 border-t border-zinc-200 bg-cream/98 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-10px_25px_rgba(0,0,0,0.10)] backdrop-blur sm:p-5">
            <button type="button" onClick={onClose} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-700">Cancel</button>
            <button type="button" onClick={save} disabled={saving} className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-60">{saving ? 'Saving…' : (isDuplicate ? "Save Duplicate" : isEditing ? "Save Changes" : "Save Event")}</button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}


function AddSchoolModal({ onClose, onSave }) {
  const [name, setName] = useState('');
  const [irm, setIrm] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateZip, setStateZip] = useState('');
  const [contactFirst, setContactFirst] = useState('');
  const [contactLast, setContactLast] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactTitle, setContactTitle] = useState('');
  const [secondaryContactFirst, setSecondaryContactFirst] = useState('');
  const [secondaryContactLast, setSecondaryContactLast] = useState('');
  const [secondaryContactEmail, setSecondaryContactEmail] = useState('');
  const [secondaryContactTitle, setSecondaryContactTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const save = () => {
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Please enter a school/account name.');
      return;
    }

    onSave({
      name: cleanName,
      originalName: cleanName,
      irm,
      address,
      city,
      stateZip,
      contactFirst,
      contactLast,
      contactPhone,
      contactEmail,
      contactTitle,
      secondaryContactFirst,
      secondaryContactLast,
      secondaryContactEmail,
      secondaryContactTitle,
      notes,
      referenceImages: [],
      active: true
    });
  };

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 bg-zinc-950/30 p-4 backdrop-blur-sm" onClick={onClose}>
        <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="mx-auto mt-2 max-h-[95vh] max-w-3xl overflow-hidden rounded-[2rem] bg-cream shadow-2xl sm:mt-8">
          <div className="border-b border-zinc-200 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">Add School</Pill>
                <h2 className="mt-3 text-2xl font-semibold text-zinc-950">Create a School List record</h2>
                <p className="mt-1 text-sm text-zinc-600">This adds a school/account to the School List database only. It does not create a calendar event.</p>
              </div>
              <button onClick={onClose} className="rounded-full bg-white p-2 text-zinc-500 hover:text-zinc-900"><X size={18} /></button>
            </div>
          </div>

          <div className="max-h-[72vh] space-y-4 overflow-auto p-5">
            {error ? <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">{error}</div> : null}

            <div className="grid gap-4 md:grid-cols-2">
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4 md:col-span-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">School / Account Name <span className="text-rose-600">*</span></div>
                <input value={name} onChange={(e) => { setName(e.target.value); setError(''); }} placeholder="Example: New School Name (District)" className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>

              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">IRM</div>
                <input value={irm} onChange={(e) => setIrm(e.target.value)} placeholder="Optional" className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>

              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Address</div>
                <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address" className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>

              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">City</div>
                <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="City" className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>

              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">State / Zip</div>
                <input value={stateZip} onChange={(e) => setStateZip(e.target.value)} placeholder="NY 12345" className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contact First Name</div>
                <input value={contactFirst} onChange={(e) => setContactFirst(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contact Last Name</div>
                <input value={contactLast} onChange={(e) => setContactLast(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contact Phone</div>
                <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contact Email</div>
                <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
              <label className="rounded-3xl border border-zinc-200 bg-white/70 p-4 md:col-span-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Contact Title</div>
                <input value={contactTitle} onChange={(e) => setContactTitle(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
              </label>
            </div>

            <div className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <div className="text-sm font-semibold text-zinc-800">Secondary Contact</div>
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <label>
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">First Name</div>
                  <input value={secondaryContactFirst} onChange={(e) => setSecondaryContactFirst(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
                </label>
                <label>
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Last Name</div>
                  <input value={secondaryContactLast} onChange={(e) => setSecondaryContactLast(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
                </label>
                <label>
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Email</div>
                  <input type="email" value={secondaryContactEmail} onChange={(e) => setSecondaryContactEmail(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
                </label>
                <label>
                  <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Title</div>
                  <input value={secondaryContactTitle} onChange={(e) => setSecondaryContactTitle(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
                </label>
              </div>
            </div>

            <label className="block rounded-3xl border border-zinc-200 bg-white/70 p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">School Notes</div>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={4} placeholder="Persistent notes about this school/account..." className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none ring-sage/30 focus:ring-4" />
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-200 p-5">
            <button type="button" onClick={onClose} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-700">Cancel</button>
            <button type="button" onClick={save} className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm">Save School</button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}

function CarrieView({ query, onClickEvent, photographers, assistants, events, onSchedule, schoolsList, setSchools, onSchoolAdded, canEdit = true, rolloutCapacityOverrides = {} }) {
  // Fall 2026 is intentionally left on its existing filtering/state path. Spring
  // 2027 is additive and independent so introducing the new season cannot reset
  // or reinterpret Carrie's existing Fall 2026 working list.
  const fallSchools = useMemo(() => getSchoolsToScheduleFromList(schoolsList, events), [schoolsList, events]);
  const springSchools = useMemo(() => getSchoolsToScheduleSpring2027FromList(schoolsList, events), [schoolsList, events]);
  const availability = useMemo(() => getCarrie2026To2027Availability(events, photographers, rolloutCapacityOverrides), [events, photographers, rolloutCapacityOverrides]);
  const [selectedSchool, setSelectedSchool] = useState(fallSchools[0] || springSchools[0] || null);
  const [selectedSeason, setSelectedSeason] = useState(fallSchools.length ? 'Fall 2026' : 'Spring 2027');
  const [schedulingSchool, setSchedulingSchool] = useState(null);
  const [schedulingSeason, setSchedulingSeason] = useState('Fall 2026');
  const [addingEvent, setAddingEvent] = useState(false);
  const [addingEventDefaultDate, setAddingEventDefaultDate] = useState(todayKey());
  const [addingSchool, setAddingSchool] = useState(false);
  const [noFallUndo, setNoFallUndo] = useState(null);
  const [noSpringUndo, setNoSpringUndo] = useState(null);

  const setNoFallScheduling = async (school, value) => {
    if (!school) return;
    const originalName = school.originalName || school.name;
    const nextSchool = { ...school, noFallSchedulingFall2026: value };

    setSchools?.(prev => (prev || []).map(item => (item.originalName || item.name) === originalName ? { ...item, noFallSchedulingFall2026: value } : item));
    setNoFallUndo(value ? { school: nextSchool, originalName } : null);

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) return;

    const updatePayload = { no_fall_scheduling_fall_2026: value, updated_at: new Date().toISOString() };
    const { error } = school.id
      ? await supabase.from('schools').update(updatePayload).eq('id', school.id)
      : await supabase.from('schools').update(updatePayload).eq('original_name', originalName);

    if (error) {
      setSchools?.(prev => (prev || []).map(item => (item.originalName || item.name) === originalName ? { ...item, noFallSchedulingFall2026: !value } : item));
      setNoFallUndo(null);
      alert(`Could not update No Fall Scheduling: ${error.message}`);
    }
  };


  const setNoSpringScheduling = async (school, value) => {
    if (!school) return;
    if (!school.id) {
      alert('Could not update No Spring Scheduling because the canonical School List row id is missing. No school data was changed.');
      return;
    }

    const originalName = school.originalName || school.name;
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      alert('Supabase is not connected, so No Spring Scheduling could not be saved. No school data was changed.');
      return;
    }

    const updatePayload = { no_spring_scheduling_spring_2027: value, updated_at: new Date().toISOString() };
    const { data, error } = await supabase
      .from('schools')
      .update(updatePayload)
      .eq('id', school.id)
      .select('id, no_spring_scheduling_spring_2027')
      .single();

    if (error || !data?.id) {
      alert(`Could not update No Spring Scheduling: ${error?.message || 'Supabase did not confirm the canonical school row.'}`);
      return;
    }

    const savedValue = Boolean(data.no_spring_scheduling_spring_2027);
    setSchools?.(prev => (prev || []).map(item => item.id === school.id ? { ...item, noSpringSchedulingSpring2027: savedValue } : item));
    setNoSpringUndo(savedValue ? { school: { ...school, noSpringSchedulingSpring2027: true }, originalName } : null);
  };

  useEffect(() => {
    const activeSchools = selectedSeason === 'Spring 2027' ? springSchools : fallSchools;
    if (selectedSchool && activeSchools.some(school => school.name === selectedSchool.name)) return;

    if (activeSchools.length) {
      setSelectedSchool(activeSchools[0]);
      return;
    }

    const fallbackSeason = selectedSeason === 'Spring 2027' ? 'Fall 2026' : 'Spring 2027';
    const fallbackSchools = fallbackSeason === 'Spring 2027' ? springSchools : fallSchools;
    setSelectedSeason(fallbackSchools.length ? fallbackSeason : selectedSeason);
    setSelectedSchool(fallbackSchools[0] || null);
  }, [fallSchools, springSchools, selectedSchool, selectedSeason]);

  const q = query.trim().toLowerCase();
  const matchesCarrieQuery = (item) => !q || [item.name, item.displayName, item.notes, item.lastEvent?.title, item.lastEvent?.notes, ...(item.referencePhotographers || []), ...(item.lastEvent?.photographers || []), ...(item.lastEvent?.assistants || [])].filter(Boolean).join('\n').toLowerCase().includes(q);
  const filteredFallSchools = fallSchools.filter(matchesCarrieQuery);
  const filteredSpringSchools = springSchools.filter(matchesCarrieQuery);

  const saveSchool = async (schoolValues) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      alert('Supabase is not connected, so this school cannot be saved yet.');
      return;
    }

    const previousSchool = (schoolsList || []).find(school =>
      (schoolValues?.id && school.id === schoolValues.id) ||
      (school.originalName || school.name) === (schoolValues.originalName || schoolValues.name)
    ) || {};
    const row = schoolValues?.id ? buildSafeSchoolUpdateRow(previousSchool, schoolValues) : schoolToSupabaseRow(schoolValues);
    const result = await runSchoolMutationWithColumnFallback(
      async (payload) => schoolValues?.id
        ? await supabase.from('schools').update(payload).eq('id', schoolValues.id).select().single()
        : await supabase.from('schools').upsert(payload, { onConflict: 'original_name' }).select().single(),
      row
    );

    const { data, error } = result;

    if (error) {
      alert(`Could not save school: ${error.message}`);
      return;
    }

    const savedSchool = supabaseRowToSchool(data);
    setSchools?.(prev => {
      const without = (prev || []).filter(school => {
        if (school.id && savedSchool.id) return school.id !== savedSchool.id;
        return (school.originalName || school.name) !== (savedSchool.originalName || savedSchool.name);
      });
      return [...without, savedSchool].sort((a, b) => a.name.localeCompare(b.name));
    });
    onSchoolAdded?.(savedSchool.name);
    setAddingSchool(false);
  };

  return (
    <div className="-mx-1.5 space-y-4 sm:mx-0">
      <div className="px-1.5 sm:px-0 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Carrie View</h2>
          <p className="mt-1 text-sm text-zinc-600">Scheduling workspace for schools, new events, and School List records.</p>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2 sm:justify-end">
            <button type="button" onClick={() => setAddingEvent(true)} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5"><Plus size={16} /> Add Event</button>
            <button type="button" onClick={() => setAddingSchool(true)} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/80 px-4 py-2 text-sm font-semibold text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]"><Plus size={16} /> Add School</button>
          </div>
        ) : null}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(360px,0.95fr)_minmax(520px,1.25fr)]">
        <div className="space-y-4">
          <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm xl:flex xl:max-h-[430px] xl:flex-col xl:overflow-hidden">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="max-w-xl">
                <h2 className="text-lg font-semibold text-zinc-950">To Be Scheduled <span className="text-zinc-500">[Fall 2026]</span></h2>
                <p className="mt-1 text-sm leading-6 text-zinc-600">Existing Fall 2026 working list. Scheduled schools and No Fall Scheduling schools stay off this list.</p>
              </div>
              <Pill className="shrink-0 border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">{filteredFallSchools.length} to schedule</Pill>
            </div>
            <div className="space-y-2 xl:min-h-0 xl:flex-1 xl:overflow-auto xl:pr-1">
              {filteredFallSchools.map(item => (
                <div key={`fall-${item.name}`} onClick={() => { setSelectedSeason('Fall 2026'); setSelectedSchool(item); }} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { setSelectedSeason('Fall 2026'); setSelectedSchool(item); } }} className={`w-full cursor-pointer rounded-2xl border p-3 text-left transition hover:-translate-y-0.5 hover:shadow-soft ${selectedSeason === 'Fall 2026' && selectedSchool?.name === item.name ? 'border-[#AEBB9E] bg-[#DDE8D2]/70' : 'border-zinc-200 bg-cream/75'}`}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="text-sm font-semibold text-zinc-950">{item.displayName || item.name}</div>
                      <div className="mt-1 text-xs text-zinc-500">{item.lastEvent ? `2025 reference: ${formatDate(item.lastEvent.date)}` : 'No imported Fall 2025 event matched yet'}</div>
                    </div>
                    {item.irm ? <Pill className="border-zinc-200 bg-white text-zinc-700">IRM {item.irm}</Pill> : null}
                  </div>
                  <div className="mt-2 text-xs text-zinc-600">{item.lastEvent?.title || 'Needs historical matching/review'}</div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div className="min-h-7">{item.lastEvent ? <div className="text-xs text-zinc-500">2025 Fall assigned: {formatPrimaryPhotographerList(item.referencePhotographers || [], '—')}</div> : null}</div>
                    {canEdit ? <button type="button" onClick={(event) => { event.stopPropagation(); setNoFallScheduling(item, true); }} className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50">No Fall Scheduling</button> : null}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm xl:flex xl:max-h-[680px] xl:flex-col xl:overflow-hidden">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="max-w-xl">
                <h2 className="text-lg font-semibold text-zinc-950">To Be Scheduled <span className="text-zinc-500">[Spring 2027]</span></h2>
                <p className="mt-1 text-sm leading-6 text-zinc-600">Spring 2027 is tracked independently. A school drops off once it has a Spring 2027 production event or is marked No Spring Scheduling.</p>
              </div>
              <Pill className="shrink-0 border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">{filteredSpringSchools.length} to schedule</Pill>
            </div>
            <div className="space-y-2 xl:min-h-0 xl:flex-1 xl:overflow-auto xl:pr-1">
              {filteredSpringSchools.map(item => (
                <div key={`spring-${item.name}`} onClick={() => { setSelectedSeason('Spring 2027'); setSelectedSchool(item); }} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { setSelectedSeason('Spring 2027'); setSelectedSchool(item); } }} className={`w-full cursor-pointer rounded-2xl border p-3 text-left transition hover:-translate-y-0.5 hover:shadow-soft ${selectedSeason === 'Spring 2027' && selectedSchool?.name === item.name ? 'border-[#AEBB9E] bg-[#DDE8D2]/70' : 'border-zinc-200 bg-cream/75'}`}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="text-sm font-semibold text-zinc-950">{item.displayName || item.name}</div>
                      <div className="mt-1 text-xs text-zinc-500">{item.lastEvent ? `Spring 2026 reference: ${formatDate(item.lastEvent.date)}` : 'No imported Spring 2026 event matched yet'}</div>
                    </div>
                    {item.irm ? <Pill className="border-zinc-200 bg-white text-zinc-700">IRM {item.irm}</Pill> : null}
                  </div>
                  <div className="mt-2 text-xs text-zinc-600">{item.lastEvent?.title || 'Needs historical matching/review'}</div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div className="min-h-7">{item.lastEvent ? <div className="text-xs text-zinc-500">2026 Spring assigned: {formatPrimaryPhotographerList(item.referencePhotographers || [], '—')}</div> : null}</div>
                    {canEdit ? <button type="button" onClick={(event) => { event.stopPropagation(); setNoSpringScheduling(item, true); }} className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50">No Spring Scheduling</button> : null}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        <section className="space-y-3">
          <div className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm xl:max-h-[876px] xl:overflow-auto">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-zinc-950">Selected School</h2>
                <p className="mt-1 text-sm text-zinc-600">Review history, contacts, notes, and prior assignments before scheduling.</p>
              </div>
              {selectedSchool && canEdit ? <button type="button" onClick={() => { setSchedulingSeason(selectedSeason); setSchedulingSchool(selectedSchool); }} className="inline-flex min-h-11 items-center justify-center rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5">Schedule for {selectedSeason}</button> : null}
            </div>
            <SchoolHistoryPanel school={selectedSchool} onClickEvent={onClickEvent} />
          </div>
        </section>
      </div>

      <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-zinc-950">2026–2027 Date Availability</h2>
          <p className="mt-1 text-sm text-zinc-600">August 1, 2026 through June 30, 2027, including weekends. Availability reflects booked events and weekly rollout capacity.</p>
        </div>
        <div className="grid max-h-[680px] gap-2 overflow-auto pr-1 md:grid-cols-2 xl:grid-cols-3">
          {availability.map(day => (
            <button key={day.date} type="button" onClick={() => { if (!canEdit) return; setAddingEventDefaultDate(day.date); setAddingEvent(true); }} className={`rounded-2xl border p-3 text-left transition ${canEdit ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-soft focus:outline-none focus:ring-4 focus:ring-[#AEBB9E]/30' : ''} ${day.capacity.className || 'border-zinc-200 bg-cream/75 text-zinc-800'}`} title={canEdit ? `Add an event on ${formatDate(day.date)}` : undefined}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">{formatDate(day.date)}</div>
                  <div className="mt-1 text-xs opacity-75">{day.scheduledCount ? `${day.scheduledCount} scheduled item${day.scheduledCount === 1 ? '' : 's'}` : 'No events scheduled yet'}</div>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-2">
                  <Pill className="border-current bg-white/60 text-current">Day: {day.dayRollouts} rollout{day.dayRollouts === 1 ? '' : 's'}</Pill>
                  <Pill className="border-current bg-white/60 text-current">Week: {day.weekRollouts} / {day.weeklyCapacity}</Pill>
                </div>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/70">
                <div className={`${day.capacity.barClassName || 'bg-emerald-500'} h-full rounded-full`} style={{ width: `${Math.min(100, Math.round((day.weekRollouts / day.weeklyCapacity) * 100))}%` }} />
              </div>
              <div className="mt-3 text-xs leading-relaxed opacity-70">Currently Booked: {day.scheduled.map(event => event.title).join(', ') || '—'}</div>
            </button>
          ))}
        </div>
      </section>
      {canEdit ? <SchedulingModal school={schedulingSchool} photographers={photographers} assistants={assistants} events={events} onClose={() => setSchedulingSchool(null)} onSave={onSchedule} defaultDate={addingEventDefaultDate} season={schedulingSeason} /> : null}
      {canEdit && noFallUndo ? (
        <div className="fixed bottom-24 left-1/2 z-50 w-[min(92vw,520px)] -translate-x-1/2 rounded-2xl border border-slate-200 bg-zinc-950 px-4 py-3 text-sm text-white shadow-2xl sm:bottom-6">
          <div className="flex items-center justify-between gap-3">
            <div><span className="font-semibold">{noFallUndo.school?.displayName || noFallUndo.school?.name}</span> marked No Fall Scheduling.</div>
            <button type="button" onClick={() => setNoFallScheduling(noFallUndo.school, false)} className="rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950">Undo</button>
          </div>
        </div>
      ) : null}
      {canEdit && noSpringUndo ? (
        <div className="fixed bottom-24 left-1/2 z-50 w-[min(92vw,520px)] -translate-x-1/2 rounded-2xl border border-slate-200 bg-zinc-950 px-4 py-3 text-sm text-white shadow-2xl sm:bottom-6">
          <div className="flex items-center justify-between gap-3">
            <div><span className="font-semibold">{noSpringUndo.school?.displayName || noSpringUndo.school?.name}</span> marked No Spring Scheduling.</div>
            <button type="button" onClick={() => setNoSpringScheduling(noSpringUndo.school, false)} className="rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-zinc-950">Undo</button>
          </div>
        </div>
      ) : null}
      {canEdit && addingEvent && <AddEventModal photographers={photographers} assistants={assistants} events={events} schools={schoolsList} onClose={() => setAddingEvent(false)} onSave={onSchedule} defaultDate={addingEventDefaultDate} sourceLabel="Carrie View" />}
      {canEdit && addingSchool && <AddSchoolModal onClose={() => setAddingSchool(false)} onSave={saveSchool} />}
    </div>
  );
}


function EditSchoolModal({ school, onClose, onSave }) {
  const [name, setName] = useState(school?.name || '');
  const [irm, setIrm] = useState(school?.irm ?? '');
  const [address, setAddress] = useState(school?.address || '');
  const [city, setCity] = useState(school?.city || '');
  const [stateZip, setStateZip] = useState(school?.stateZip || '');
  const [contactFirst, setContactFirst] = useState(school?.contactFirst || '');
  const [contactLast, setContactLast] = useState(school?.contactLast || '');
  const [contactPhone, setContactPhone] = useState(school?.contactPhone || '');
  const [contactEmail, setContactEmail] = useState(school?.contactEmail || '');
  const [contactTitle, setContactTitle] = useState(school?.contactTitle || '');
  const [secondaryContactFirst, setSecondaryContactFirst] = useState(school?.secondaryContactFirst || '');
  const [secondaryContactLast, setSecondaryContactLast] = useState(school?.secondaryContactLast || '');
  const [secondaryContactEmail, setSecondaryContactEmail] = useState(school?.secondaryContactEmail || '');
  const [secondaryContactTitle, setSecondaryContactTitle] = useState(school?.secondaryContactTitle || '');
  const [newNote, setNewNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const [referenceImages, setReferenceImages] = useState(school?.referenceImages || []);
  const [noFallSchedulingFall2026, setNoFallSchedulingFall2026] = useState(Boolean(school?.noFallSchedulingFall2026));
  const [noSpringSchedulingSpring2027, setNoSpringSchedulingSpring2027] = useState(Boolean(school?.noSpringSchedulingSpring2027));

  useEffect(() => {
    setName(school?.name || '');
    setIrm(school?.irm ?? '');
    setAddress(school?.address || '');
    setCity(school?.city || '');
    setStateZip(school?.stateZip || '');
    setContactFirst(school?.contactFirst || '');
    setContactLast(school?.contactLast || '');
    setContactPhone(school?.contactPhone || '');
    setContactEmail(school?.contactEmail || '');
    setContactTitle(school?.contactTitle || '');
    setSecondaryContactFirst(school?.secondaryContactFirst || '');
    setSecondaryContactLast(school?.secondaryContactLast || '');
    setSecondaryContactEmail(school?.secondaryContactEmail || '');
    setSecondaryContactTitle(school?.secondaryContactTitle || '');
    setNewNote('');
    setSaveStatus('');
    setSaving(false);
    setReferenceImages(school?.referenceImages || []);
    setNoFallSchedulingFall2026(Boolean(school?.noFallSchedulingFall2026));
    setNoSpringSchedulingSpring2027(Boolean(school?.noSpringSchedulingSpring2027));
  }, [school]);

  if (!school) return null;

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName || saving) return;
    setSaving(true);
    setSaveStatus('Saving school changes…');
    try {
      const result = await onSave(school.originalName || school.name, {
        id: school.id,
        originalName: school.originalName || school.name,
        name: cleanName,
        irm: irm === '' ? null : Number(irm),
        address,
        city,
        stateZip,
        contactFirst,
        contactLast,
        contactPhone,
        contactEmail,
        contactTitle,
        secondaryContactFirst,
        secondaryContactLast,
        secondaryContactEmail,
        secondaryContactTitle,
        notes: school.notes || '',
        newNote: newNote.trim(),
        referenceImages,
        noFallSchedulingFall2026,
        noSpringSchedulingSpring2027
      });
      if (result === false) {
        setSaveStatus('Save failed. Check the message on the School List page.');
        setSaving(false);
        return;
      }
      setSaveStatus('Saved.');
    } catch (error) {
      const message = error?.message || 'Unknown save error.';
      setSaveStatus(`Save failed: ${message}`);
      if (typeof window !== 'undefined') window.alert(`Could not save school: ${message}`);
      setSaving(false);
    }
  };

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-stretch justify-center bg-zinc-950/25 p-2 backdrop-blur-sm sm:block sm:p-4" onClick={onClose}>
      <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="flex h-[calc(100dvh-1rem)] w-full max-w-2xl flex-col overflow-hidden rounded-[1.35rem] bg-cream shadow-2xl sm:mx-auto sm:mt-6 sm:h-auto sm:max-h-[95vh] sm:rounded-[2rem]">
        <div className="shrink-0 border-b border-zinc-200 bg-cream px-4 py-3 sm:px-5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-lg font-black leading-tight text-zinc-950 sm:text-xl sm:font-semibold">Edit School</h2>
              <p className="mt-1 text-xs leading-5 text-zinc-600 sm:text-sm">Edits save to Supabase. School Notes should remain attached to this school record.</p>
            </div>
            <button onClick={onClose} className="rounded-full bg-white p-2 text-zinc-500 hover:text-zinc-900"><X size={18} /></button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <div className="grid gap-4">
          <label className="text-sm font-medium text-zinc-700">School Name
            <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
          </label>
          <label className="text-sm font-medium text-zinc-700">IRM
            <input type="number" value={irm ?? ''} onChange={(e) => setIrm(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="text-sm font-medium text-zinc-700 sm:col-span-3">Address
              <input value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700 sm:col-span-2">City
              <input value={city} onChange={(e) => setCity(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700">State Zip
              <input value={stateZip} onChange={(e) => setStateZip(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium text-zinc-700">Contact First
              <input value={contactFirst} onChange={(e) => setContactFirst(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700">Contact Last
              <input value={contactLast} onChange={(e) => setContactLast(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700">Contact Phone
              <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700">Contact Email
              <input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
            <label className="text-sm font-medium text-zinc-700 sm:col-span-2">Contact Title
              <input value={contactTitle} onChange={(e) => setContactTitle(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
            </label>
          </div>
          <section className="rounded-2xl border border-zinc-200 bg-white/70 p-3">
            <div className="text-sm font-semibold text-zinc-800">Secondary Contact</div>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium text-zinc-700">First
                <input value={secondaryContactFirst} onChange={(e) => setSecondaryContactFirst(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
              </label>
              <label className="text-sm font-medium text-zinc-700">Last
                <input value={secondaryContactLast} onChange={(e) => setSecondaryContactLast(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
              </label>
              <label className="text-sm font-medium text-zinc-700">Email
                <input value={secondaryContactEmail} onChange={(e) => setSecondaryContactEmail(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
              </label>
              <label className="text-sm font-medium text-zinc-700">Title
                <input value={secondaryContactTitle} onChange={(e) => setSecondaryContactTitle(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
              </label>
            </div>
          </section>
          <section className="rounded-2xl border border-zinc-200 bg-white/70 p-3">
            <div className="text-sm font-semibold text-zinc-800">School Notes ({getNoteHistory(school.noteAttribution).length})</div>
            <div className="mt-3"><NoteHistoryList entries={getNoteHistory(school.noteAttribution)} /></div>
            {school.notes ? (
              <div className="mt-4 rounded-2xl border border-zinc-200 bg-cream/70 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Stored School Notes</div>
                <LinkifiedText text={school.notes} className="mt-2 text-sm leading-6 text-zinc-700" />
              </div>
            ) : null}
          </section>
          <label className="text-sm font-medium text-zinc-700">Add New Note
            <textarea value={newNote} onChange={(e) => setNewNote(e.target.value)} rows={5} placeholder="Add a new school note. Existing note history cannot be edited." className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm leading-6 outline-none focus:border-[#AEBB9E]" />
          </label>
          <label className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-3 text-sm text-zinc-700">
            <input type="checkbox" checked={noFallSchedulingFall2026} onChange={(e) => setNoFallSchedulingFall2026(e.target.checked)} className="mt-1 h-4 w-4 rounded border-zinc-300 text-zinc-900" />
            <span>
              <span className="font-semibold text-zinc-900">No Fall Scheduling</span>
              <span className="mt-1 block text-xs leading-5 text-zinc-500">Hide this school from Carrie View’s Fall 2026 To Be Scheduled list. This is reversible.</span>
            </span>
          </label>
          <label className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-3 text-sm text-zinc-700">
            <input type="checkbox" checked={noSpringSchedulingSpring2027} onChange={(e) => setNoSpringSchedulingSpring2027(e.target.checked)} className="mt-1 h-4 w-4 rounded border-zinc-300 text-zinc-900" />
            <span>
              <span className="font-semibold text-zinc-900">No Spring Scheduling</span>
              <span className="mt-1 block text-xs leading-5 text-zinc-500">Hide this school from Carrie View’s Spring 2027 To Be Scheduled list. This is reversible and independent from Fall 2026.</span>
            </span>
          </label>
          </div>
        </div>
        <div className="shrink-0 border-t border-zinc-200 bg-cream/95 px-4 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:px-5">
          {saveStatus ? <div className="mb-3 rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/50 px-3 py-2 text-sm font-semibold text-zinc-800">{saveStatus}</div> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={saving} className="rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60">Cancel</button>
            <button type="button" onClick={handleSave} disabled={saving} className="rounded-full bg-zinc-950 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60">{saving ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function MergeSchoolModal({ sourceSchool, schools, onClose, onMerge }) {
  const targets = schools.filter(school => school.originalName !== sourceSchool?.originalName);
  const [targetName, setTargetName] = useState(targets[0]?.originalName || '');

  useEffect(() => {
    const nextTargets = schools.filter(school => school.originalName !== sourceSchool?.originalName);
    setTargetName(nextTargets[0]?.originalName || '');
  }, [sourceSchool, schools]);

  if (!sourceSchool) return null;
  const target = schools.find(school => school.originalName === targetName);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 bg-zinc-950/25 p-4 backdrop-blur-sm" onClick={onClose}>
      <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="mx-auto mt-2 max-h-[95vh] max-w-2xl overflow-auto rounded-[2rem] bg-cream p-4 shadow-2xl sm:mt-10 sm:p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-zinc-950">Merge School</h2>
            <p className="mt-1 text-sm text-zinc-600">Merge duplicate accounts so their notes and history appear on one School List page.</p>
          </div>
          <button onClick={onClose} className="rounded-full bg-white p-2 text-zinc-500 hover:text-zinc-900"><X size={18} /></button>
        </div>
        <div className="mt-5 rounded-2xl border border-zinc-200 bg-white/70 p-4 text-sm text-zinc-700">
          <div><span className="font-semibold">Merge from:</span> {sourceSchool.name}</div>
          <label className="mt-4 block font-medium text-zinc-700">Merge into
            <select value={targetName} onChange={(e) => setTargetName(e.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]">
              {targets.map(school => <option key={school.originalName} value={school.originalName}>{school.name}</option>)}
            </select>
          </label>
          {target ? <p className="mt-3 text-xs text-zinc-500">After merging, {sourceSchool.name} will be hidden from the main list, and its imported records will show under {target.name}. Existing notes are appended to the target notes.</p> : null}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-full border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-700 hover:bg-zinc-50">Cancel</button>
          <button disabled={!targetName} onClick={() => onMerge(sourceSchool.originalName, targetName)} className="rounded-xl bg-zinc-950 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-40">Merge</button>
        </div>
      </motion.div>
    </motion.div>
  );
}


function MobileSchoolDetail({ school, onBack, onClickEvent, onEdit, onMerge }) {
  if (!school) return null;

  const addressLine = [school.address, [school.city, school.stateZip].filter(Boolean).join(', ')].filter(Boolean).join('\n');
  const schoolNoteHistory = getNoteHistory(school.noteAttribution);
  const visiblePlainSchoolNotes = getVisiblePlainSchoolNotes(school.notes);
  const plainSchoolNoteCount = countPlainSchoolNoteBlocks(visiblePlainSchoolNotes);
  const totalSchoolNoteCount = schoolNoteHistory.length + plainSchoolNoteCount;
  const grouped = (school.history || []).reduce((acc, event) => {
    if (!event || !event.date) return acc;
    const season = getSeasonLabel(event.date);
    acc[season] ||= [];
    acc[season].push(event);
    return acc;
  }, {});
  const seasons = ['Fall 2026', 'Spring 2026', 'Fall 2025', 'Spring 2025'];
  const allHistory = (school.history || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const pictureInfoHistory = getPictureDayInfoHistory(school.history || []);
  const photographerHistory = getSchoolPhotographerHistory(school.history || []);
  const primaryName = [school.contactFirst, school.contactLast].filter(Boolean).join(' ');
  const secondaryName = [school.secondaryContactFirst, school.secondaryContactLast].filter(Boolean).join(' ');

  return (
    <section className="flex h-[calc(100dvh-4.75rem)] min-h-[520px] max-w-full flex-col overflow-hidden rounded-[1.35rem] border border-zinc-200 bg-white/90 shadow-sm">
      <div className="sticky top-0 z-10 border-b border-zinc-200 bg-white/95 px-3 py-2.5 backdrop-blur">
        <button type="button" onClick={onBack} className="mb-2 inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-cream/80 px-3 py-1.5 text-xs font-black text-zinc-700">
          <ChevronLeft size={14} /> Back to Schools
        </button>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-black leading-tight text-zinc-950">{school.name}</h2>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {school.irm ? <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-[10px] text-zinc-800">IRM {school.irm}</Pill> : <Pill className="border-zinc-200 bg-white text-[10px] text-zinc-600">No IRM</Pill>}
              <Pill className="border-zinc-200 bg-white text-[10px] text-zinc-600">{(school.history || []).length} record{(school.history || []).length === 1 ? '' : 's'}</Pill>
              {school.noFallSchedulingFall2026 ? <Pill className="border-slate-200 bg-slate-50 text-[10px] text-slate-700">No Fall Scheduling</Pill> : null}
            </div>
          </div>
          {(onEdit || onMerge) ? (
            <div className="flex shrink-0 gap-1.5">
              {onEdit ? <button type="button" onClick={() => onEdit(school)} className="rounded-full bg-zinc-950 px-3 py-1.5 text-xs font-black text-white">Edit</button> : null}
              {onMerge ? <button type="button" onClick={() => onMerge(school)} className="rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-3 py-1.5 text-xs font-black text-zinc-900">Merge</button> : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="grid gap-2">
          <div className="rounded-2xl border border-zinc-200 bg-cream/80 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Address</div>
              {school.address ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([school.address, school.city, school.stateZip].filter(Boolean).join('\n'))}`} target="_blank" rel="noreferrer" className="rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-2.5 py-1 text-[11px] font-black text-zinc-900">Maps</a> : null}
            </div>
            <div className="mt-1 whitespace-pre-wrap text-sm font-semibold leading-5 text-zinc-800">{addressLine || '—'}</div>
          </div>

          <div className="grid gap-2">
            <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
              <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Primary Contact</div>
              <div className="mt-1 text-sm font-black text-zinc-900">{primaryName || '—'}</div>
              {school.contactTitle ? <div className="text-xs font-semibold text-zinc-500">{school.contactTitle}</div> : null}
              {school.contactPhone ? <div className="mt-1 text-sm font-semibold text-zinc-700">{school.contactPhone}</div> : null}
              {school.contactEmail ? <div className="break-words text-xs font-semibold text-zinc-600">{school.contactEmail}</div> : null}
              <div className="mt-2 flex flex-wrap gap-1.5">
                {school.contactPhone ? <a href={`tel:${school.contactPhone}`} className="rounded-full border border-zinc-200 bg-cream/80 px-3 py-1.5 text-xs font-black text-zinc-800">Call</a> : null}
                {school.contactEmail ? <a href={`mailto:${school.contactEmail}`} className="rounded-full border border-zinc-200 bg-cream/80 px-3 py-1.5 text-xs font-black text-zinc-800">Email</a> : null}
              </div>
            </div>

            {[school.secondaryContactFirst, school.secondaryContactLast, school.secondaryContactEmail, school.secondaryContactTitle].some(Boolean) ? (
              <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
                <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Secondary Contact</div>
                <div className="mt-1 text-sm font-black text-zinc-900">{secondaryName || '—'}</div>
                {school.secondaryContactTitle ? <div className="text-xs font-semibold text-zinc-500">{school.secondaryContactTitle}</div> : null}
                {school.secondaryContactEmail ? <div className="break-words text-xs font-semibold text-zinc-600">{school.secondaryContactEmail}</div> : null}
                {school.secondaryContactEmail ? <a href={`mailto:${school.secondaryContactEmail}`} className="mt-2 inline-flex rounded-full border border-zinc-200 bg-cream/80 px-3 py-1.5 text-xs font-black text-zinc-800">Email</a> : null}
              </div>
            ) : null}
          </div>

          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-black uppercase tracking-wide text-zinc-500">School Notes ({totalSchoolNoteCount})</div>
              {onEdit ? <button type="button" onClick={() => onEdit(school)} className="rounded-full border border-zinc-200 bg-cream/80 px-2.5 py-1 text-[11px] font-black text-zinc-800">Add Note</button> : null}
            </div>
            <div className="mt-2 rounded-2xl border border-zinc-100 bg-cream/60 p-2">
              <NoteHistoryList entries={schoolNoteHistory} />
              {visiblePlainSchoolNotes ? (
                <div className="mt-2 text-xs leading-5 text-zinc-700">
                  <div className="mb-1 font-black uppercase tracking-wide text-zinc-500">{getPlainSchoolNoteLabel(visiblePlainSchoolNotes)}</div>
                  <LinkifiedText text={visiblePlainSchoolNotes} />
                </div>
              ) : schoolNoteHistory.length ? null : <div className="text-xs font-semibold text-zinc-400">No notes yet.</div>}
            </div>
          </div>

          <SchoolImagesSection school={school} canEdit={Boolean(onEdit)} compact />

          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Recent / Upcoming History</div>
            <div className="mt-2 space-y-2">
              {allHistory.length ? allHistory.slice(0, 18).map(event => (
                <button key={`mobile-history-${event.id}`} type="button" onClick={() => onClickEvent(event)} className="w-full rounded-2xl border border-zinc-200 bg-cream/70 p-3 text-left">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-black text-zinc-500">{formatDate(event.date)} · {event.season || getSeasonLabel(event.date)}</div>
                      <div className="mt-0.5 truncate text-sm font-black text-zinc-950">{event.title}</div>
                      <div className="mt-0.5 truncate text-[11px] font-semibold text-zinc-500">Assigned: {formatPrimaryPhotographerList(getCurrentSchedulePhotographersForWholeEvent(event), '—', event)}</div>
                    </div>
                    <Pill className={`${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'} shrink-0 text-[9px]`}>{event.type}</Pill>
                  </div>
                </button>
              )) : <div className="rounded-xl border border-dashed border-zinc-200 bg-cream/60 p-3 text-xs font-semibold text-zinc-400">No imported records yet.</div>}
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Season Snapshot</div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {seasons.map(season => {
                const seasonEvents = grouped[season] || [];
                return (
                  <div key={`mobile-season-${season}`} className="rounded-xl border border-zinc-200 bg-cream/70 p-2">
                    <div className="text-xs font-black text-zinc-800">{season}</div>
                    <div className="mt-1 text-[11px] font-semibold text-zinc-500">{seasonEvents.length} record{seasonEvents.length === 1 ? '' : 's'}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
            <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wide text-zinc-500"><History size={14} /> Photographer History</div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {photographerHistory.length ? photographerHistory.slice(0, 8).map(item => (
                <div key={`mobile-photo-history-${item.name}`} className="rounded-xl border border-zinc-100 bg-cream/70 p-2">
                  <div className="truncate text-sm font-black text-zinc-950">{item.name}</div>
                  <div className="text-[11px] font-semibold text-zinc-500">{item.count} assignment{item.count === 1 ? '' : 's'}</div>
                  {item.lastDate ? <div className="mt-1 truncate text-[11px] text-zinc-600">Last: {shortDate(item.lastDate)}</div> : null}
                </div>
              )) : <div className="col-span-2 text-xs font-semibold text-zinc-400">No photographer history imported yet.</div>}
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-3">
            <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wide text-zinc-500"><Pencil size={14} /> Picture Day Info</div>
            <div className="mt-2 space-y-2">
              {pictureInfoHistory.length ? pictureInfoHistory.map(event => (
                <button key={`mobile-picture-info-${event.id}`} type="button" onClick={() => onClickEvent(event)} className="w-full rounded-2xl border border-zinc-200 bg-cream/70 p-3 text-left">
                  <div className="text-[11px] font-black text-zinc-500">{event.season} · {shortDate(event.date)}</div>
                  <div className="mt-1 whitespace-normal break-words text-xs font-black leading-4 text-zinc-900">{event.title}</div>
                  <PictureDayNoteGroups attribution={event.noteAttribution} notes={event.notes} eventDate={event.date} includeHistory={false} compact plainNote={<div className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-4 text-zinc-600">{event.notes}</div>} />
                </button>
              )) : <div className="text-xs font-semibold text-zinc-400">No picture day info imported yet.</div>}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}



function splitStateZip(value = '') {
  const trimmed = String(value || '').trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2 && /^[A-Z]{2}$/i.test(parts[0])) {
    return { state: parts[0].toUpperCase(), zip: parts.slice(1).join(' ') };
  }
  return { state: '', zip: trimmed };
}

function joinStateZip(state, zip, fallback = '') {
  const joined = [state, zip].filter(Boolean).join('\n').trim();
  return joined || fallback || '';
}

function schoolToSupabaseRow(school = {}) {
  const parsedStateZip = splitStateZip(school.stateZip || joinStateZip(school.state, school.zip));
  const state = school.state || parsedStateZip.state || null;
  const zip = school.zip || parsedStateZip.zip || null;
  return {
    original_name: school.originalName || school.original_name || school.name,
    name: school.name || school.originalName || school.original_name,
    district: school.district || null,
    irm: school.irm === '' || school.irm === undefined || school.irm === null ? null : Number(school.irm),
    address: school.address || null,
    city: school.city || null,
    state,
    zip,
    state_zip: school.stateZip || joinStateZip(state, zip) || null,
    notes: school.notes || null,
    school_notes_attribution: school.noteAttribution || school.school_notes_attribution || school.note_attribution || null,
    contact_first: school.contactFirst || null,
    contact_last: school.contactLast || null,
    contact_phone: school.contactPhone || null,
    contact_email: school.contactEmail || null,
    contact_title: school.contactTitle || null,
    secondary_contact_first: school.secondaryContactFirst || null,
    secondary_contact_last: school.secondaryContactLast || null,
    secondary_contact_email: school.secondaryContactEmail || null,
    secondary_contact_title: school.secondaryContactTitle || null,
    reference_images: school.referenceImages || school.reference_images || [],
    merged_into: school.mergedInto || null,
    active: school.active !== false,
    updated_at: new Date().toISOString(),
    no_fall_scheduling_fall_2026: Boolean(school.noFallSchedulingFall2026 || school.no_fall_scheduling_fall_2026),
    no_spring_scheduling_spring_2027: Boolean(school.noSpringSchedulingSpring2027 || school.no_spring_scheduling_spring_2027)
  };
}

const SCHOOL_DATA_FIELDS = [
  'district', 'irm', 'address', 'city', 'state', 'zip', 'state_zip', 'notes', 'school_notes_attribution',
  'contact_first', 'contact_last', 'contact_phone', 'contact_email', 'contact_title',
  'secondary_contact_first', 'secondary_contact_last', 'secondary_contact_email', 'secondary_contact_title',
  'reference_images', 'no_fall_scheduling_fall_2026', 'no_spring_scheduling_spring_2027'
];

function isMeaningfullyBlankSchoolValue(value) {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'string' && value.trim() === '';
}

function buildSafeSchoolUpdateRow(previousSchool = {}, nextSchool = {}, options = {}) {
  const previousRow = schoolToSupabaseRow(previousSchool || {});
  const nextRow = schoolToSupabaseRow({ ...(previousSchool || {}), ...(nextSchool || {}) });
  const payload = { updated_at: new Date().toISOString() };

  // Existing School List rows are canonical. Never let old event-derived/built-in
  // data, incomplete modal state, or a fallback school object blank out a field
  // that already has real Supabase data. Users can still replace a field with a
  // new value; this only blocks accidental blank/null regressions.
  if (options.includeIdentity !== false) {
    payload.original_name = previousRow.original_name || nextRow.original_name;
    payload.name = nextRow.name || previousRow.name;
  }

  SCHOOL_DATA_FIELDS.forEach((field) => {
    const nextValue = nextRow[field];
    const previousValue = previousRow[field];
    if (isMeaningfullyBlankSchoolValue(nextValue) && !isMeaningfullyBlankSchoolValue(previousValue)) {
      payload[field] = previousValue;
    } else {
      payload[field] = nextValue;
    }
  });

  // Merge/active status is intentionally protected. Normal edits should preserve
  // it; merge operations update it through buildSchoolMergeRow below.
  payload.merged_into = previousRow.merged_into || null;
  payload.active = previousRow.active !== false;
  return payload;
}

function buildSchoolMergeRow(sourceSchool = {}, targetOriginalName = '') {
  return {
    merged_into: targetOriginalName,
    active: false,
    updated_at: new Date().toISOString()
  };
}

function supabaseRowToSchool(row = {}) {
  return {
    id: row.id,
    originalName: row.originalName || row.original_name || row.name,
    name: row.name,
    district: row.district || '',
    irm: row.irm ?? '',
    address: row.address || '',
    city: row.city || '',
    state: row.state || '',
    zip: row.zip || '',
    stateZip: row.stateZip || row.state_zip || joinStateZip(row.state, row.zip),
    notes: row.notes || '',
    noteAttribution: normalizeAttribution(row.noteAttribution || row.school_notes_attribution || row.note_attribution),
    contactFirst: row.contactFirst || row.contact_first || '',
    contactLast: row.contactLast || row.contact_last || '',
    contactPhone: row.contactPhone || row.contact_phone || '',
    contactEmail: row.contactEmail || row.contact_email || '',
    contactTitle: row.contactTitle || row.contact_title || '',
    secondaryContactFirst: row.secondaryContactFirst || row.secondary_contact_first || '',
    secondaryContactLast: row.secondaryContactLast || row.secondary_contact_last || '',
    secondaryContactEmail: row.secondaryContactEmail || row.secondary_contact_email || '',
    secondaryContactTitle: row.secondaryContactTitle || row.secondary_contact_title || '',
    referenceImages: row.referenceImages || row.reference_images || [],
    mergedInto: row.mergedInto || row.merged_into || null,
    active: row.active !== false,
    noFallSchedulingFall2026: Boolean(row.noFallSchedulingFall2026 || row.no_fall_scheduling_fall_2026),
    noSpringSchedulingSpring2027: Boolean(row.noSpringSchedulingSpring2027 || row.no_spring_scheduling_spring_2027),
    createdAt: row.createdAt || row.created_at || '',
    updatedAt: row.updatedAt || row.updated_at || ''
  };
}


function getMissingSupabaseColumn(error) {
  const message = String(error?.message || '');
  const match = message.match(/Could not find the '([^']+)' column/i) || message.match(/column ["']?([^"'\s]+)["']? .*does not exist/i);
  return match?.[1] || null;
}

function getSchoolCompletenessScore(school = {}) {
  return [school.name, school.address, school.city, school.stateZip, school.notes, school.contactFirst, school.contactLast, school.contactPhone, school.contactEmail, school.contactTitle, school.secondaryContactFirst, school.secondaryContactLast, school.secondaryContactEmail, school.secondaryContactTitle]
    .reduce((score, value) => score + (String(value || '').trim() ? 1 : 0), 0);
}

function schoolSortTimestamp(school = {}) {
  const raw = school.updatedAt || school.updated_at || school.createdAt || school.created_at || '';
  const value = Date.parse(raw);
  return Number.isFinite(value) ? value : 0;
}

function chooseCanonicalLoadedSchool(current, candidate) {
  if (!current) return candidate;
  const candidateMerged = Boolean(candidate?.mergedInto) || candidate?.active === false;
  const currentMerged = Boolean(current?.mergedInto) || current?.active === false;

  // If duplicate school rows exist for the same original_name, a merged/inactive
  // row must win. Otherwise an older active duplicate can make a merged school
  // appear to “unmerge” after a reload.
  if (candidateMerged !== currentMerged) return candidateMerged ? candidate : current;

  const candidateTime = schoolSortTimestamp(candidate);
  const currentTime = schoolSortTimestamp(current);
  if (candidateTime !== currentTime) return candidateTime > currentTime ? candidate : current;

  const candidateScore = getSchoolCompletenessScore(candidate);
  const currentScore = getSchoolCompletenessScore(current);
  return candidateScore >= currentScore ? candidate : current;
}

function dedupeLoadedSchools(rows = []) {
  const byKey = new Map();
  (rows || []).map(supabaseRowToSchool).forEach((school) => {
    const keys = Array.from(new Set([
      school.id ? `id:${school.id}` : '',
      `original:${normalizeSchoolMatchKey(school.originalName || school.name)}`
    ].filter(Boolean)));
    const key = keys.find(item => item.startsWith('original:')) || keys[0];
    if (!key) return;
    byKey.set(key, chooseCanonicalLoadedSchool(byKey.get(key), school));
  });
  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
}

async function runSchoolMutationWithColumnFallback(buildMutation, row, maxRetries = 6, options = {}) {
  let payload = { ...(row || {}) };
  const removedColumns = [];
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const result = await buildMutation(payload);
    if (!result?.error) {
      return { ...result, removedColumns };
    }
    const missingColumn = getMissingSupabaseColumn(result.error);
    if (!missingColumn || !(missingColumn in payload)) {
      return { ...result, removedColumns };
    }
    if ((options.protectedColumns || []).includes(missingColumn)) {
      return {
        ...result,
        error: { ...result.error, message: `${result.error.message} This integrity-critical field was not removed from the save payload.` },
        removedColumns
      };
    }
    removedColumns.push(missingColumn);
    const { [missingColumn]: _discard, ...nextPayload } = payload;
    payload = nextPayload;
  }
  return { data: null, error: { message: `Could not save school after removing unavailable columns: ${removedColumns.join(', ')}` }, removedColumns };
}


function importedEventToSupabaseRow(event = {}) {
  return eventToSupabaseRow({
    ...event,
    id: `imported-${event.id}`,
    source: 'imported_code_baseline',
    sourceEventId: event.id,
    active: true
  });
}



function normalizeEventTypeName(value = '') {
  const clean = String(value || '').trim();
  if (clean.toLowerCase() === 'headshot') return 'Headshots';
  return clean || 'Special Event';
}

function normalizeImportedEventType(row = {}) {
  const rawType = normalizeEventTypeName(row.event_type);
  const title = String(row.title || '').toLowerCase();
  const date = String(row.date || '');
  const isGoogleImport = row.source === 'google_calendar_import';
  // Once a user deliberately changes an imported event to a current Scheduler
  // event type, the saved event_type is authoritative. Historical Google-import
  // title heuristics are only for legacy/raw import values and must never undo
  // an explicit Event Type selection made in the Scheduler.
  const authoritativeTypes = new Set([
    'Fall Picture Day',
    'Spring Picture Day',
    'Makeup Day',
    'Rain Date',
    'Sports',
    'Seniors',
    'Special Event',
    'Family Photos',
    'Headshots',
    'Studio Assigned Schools (SAS)',
    'Time Off',
    'Personal Appointment',
    'School Holiday Calendar',
    'Edit Day',
    'Call or Meeting'
  ]);
  if (authoritativeTypes.has(rawType)) return rawType;
  if (!isGoogleImport) return rawType || 'Special Event';
  if (title.includes('rain date') || /\brain\b/.test(title)) return 'Rain Date';
  if (title.includes('makeup') || title.includes('make up') || title.includes('retake') || rawType === 'makeup/retake') return 'Makeup Day';
  if (title.includes('sports') || rawType === 'sports') return 'Sports';
  if (title.includes('photo booth') || title.includes('photobooth') || rawType === 'photo booth') return 'Photo Booth';
  if (title.includes('headshot')) return 'Headshots';
  if (title.includes('senior') && !title.includes('underclass') && !title.includes('graduation') && !title.includes('pano')) return 'Seniors';
  if (title.includes('spring') || rawType === 'spring picture day') {
    if (!title.includes('grad') && !title.includes('graduation') && !title.includes('pano')) return 'Spring Picture Day';
  }
  const isFallWindow = date >= '2026-09-01' && date <= '2026-11-30';
  const schoolish = ['school','elem','elementary','academy','preschool','pre-k','prek','ms/hs','middle','high','upk','nursery','kindercare','learning garden','consortium','christian','jcc','boces','tsl','wildwood','heatly','pooh','savior','wonderland','little','tesago','skano','okte','arongen','karigon','shatekon','chango','craig','glencliff','rosendale','duanesburg','waterford','northville','hoosic','cohoes','green tech','gordon creek','malta','milton terrace','wood road'];
  const nonShoot = ['meeting','out of town','wedding','interview','training','jury','birthday','party','townhouse','branding','quarterly','monthly','staff meeting','workshop'];
  if (nonShoot.some(term => title.includes(term))) return title.includes('meeting') || title.includes('training') || title.includes('workshop') ? 'Call or Meeting' : 'Special Event';
  if (isFallWindow && (rawType === 'picture day' || rawType === 'review' || rawType === 'graduation/pano' || rawType === 'senior portraits' || rawType === 'internal/non-shoot review' || schoolish.some(term => title.includes(term)) || title.includes('first day') || title.includes('fall photos'))) return 'Fall Picture Day';
  if (rawType === 'picture day') return ['01','02','03','04','05','06'].includes(date.slice(5,7)) ? 'Spring Picture Day' : 'Fall Picture Day';
  if (rawType === 'senior portraits') return 'Seniors';
  if (rawType === 'internal/non-shoot review') return 'Call or Meeting';
  if (rawType === 'graduation/pano' || rawType === 'review') return 'Special Event';
  return rawType || 'Special Event';
}

function normalizeImportedCanonicalSchool(row = {}) {
  const current = String(row.canonical_school || '').trim();
  if (row.school_id || row.source !== 'google_calendar_import' || !current) return current;
  const clean = current
    .replace(/^HOLD\s+/i, '')
    .replace(/^NEW\s+/i, '')
    .replace(/\b(Fall|Spring|Picture|Photos?|Day|Makeups?|Makeup|Rain|Date|Seniors?|Senior|Underclass|Outdoor|Indoor|FULL DAY|ALL)\b/gi, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lower = `${clean} ${row.title || ''}`.toLowerCase();
  const aliasPairs = [
    ['gordon creek', 'Gordon Creek Elementary School (Ballston Spa School District)'], ['malta', 'Malta Avenue Elementary School (Ballston Spa School District)'], ['milton terrace', 'Milton Terrace Elementary School (Ballston Spa School District)'], ['wood road', 'Wood Road Elementary School (Ballston Spa School District)'],
    ['rosendale', 'Rosendale Elementary School (Niskayuna School District)'], ['craig', 'Craig Elementary School (Niskayuna School District)'], ['glencliff', 'Glencliff Elementary School (Niskayuna School District)'],
    ['skano', 'Skano Elementary School (Shenendehowa School District)'], ['arongen', 'Arongen Elementary School (Shenendehowa School District)'], ['karigon', 'Karigon Elementary School (Shenendehowa School District)'], ['okte', 'Okte Elementary School (Shenendehowa School District)'], ['shatekon', 'Shatekon Elementary School (Shenendehowa School District)'], ['tesago', 'Tesago Elementary School (Shenendehowa School District)'], ['chango', 'Chango Elementary School (Shenendehowa School District)'],
    ['jefferson', 'Jefferson Elementary School (Schalmont School District)'], ['waterford halfmoon elementary', 'Waterford Halfmoon Elem'], ['waterford halfmoon ms', 'Waterford MS/HS'], ['waterford halfmoon', 'Waterford MS/HS'],
    ['duanesburg elementary', 'Duanesburg Elementary'], ['duanesburg ms', 'Duanesburg MS/HS'], ['green tech', 'Green Tech MS/HS'], ['hoosic valley ms', 'Hoosic Valley MS/HS'], ['hoosic ms', 'Hoosic Valley MS/HS'], ['hudson valley consortium', 'Hudson Valley Consortium'],
    ['albany academy', 'The Academies (AA/G)'], ['academy', 'The Academies (AA/G)'], ['northville', 'Northville'], ['loudonville christian', 'Loudonville Christian'], ['little achiever', 'Little Achievers'], ['pooh', 'Poohs Corner'], ['heatly', 'Heatly School'], ['learning garden latham', 'Learning Garden Latham'], ['learning garden slingerlands', 'Learning Garden Slingerlands'], ['wildwood', 'Wildwood']
  ];
  const found = aliasPairs.find(([needle]) => lower.includes(needle));
  if (found) return found[1];
  const exact = SCHOOLS.find(school => school.name.toLowerCase() === clean.toLowerCase());
  return exact?.name || current;
}

function eventToSupabaseRow(event = {}) {
  return {
    client_event_id: event.id || `event-${Date.now()}`,
    title: event.title || 'Untitled Event',
    date: event.date,
    end_date: event.endDate || null,
    time: event.time || null,
    arrival_time: event.arrivalTime || null,
    event_type: normalizeEventTypeName(event.type || event.eventType || 'Special Event'),
    status: event.status || 'Scheduled',
    season: event.season || getSeasonLabel(event.date || ''),
    picture_day_info: event.notes || null,
    picture_day_info_attribution: event.noteAttribution || event.picture_day_info_attribution || null,
    canonical_school: event.canonicalSchool || null,
    school_id: event.schoolId || event.school_id || null,
    photographers: event.photographers || [],
    assistants: event.assistants || [],
    no_assistant: Boolean(event.noAssistant),
    required_photographers: getRequiredPhotographerCount(event),
    required_assistants: getRequiredAssistantCount(event),
    schedule_live_day_assignments: event.scheduleLiveDayAssignments || event.schedule_live_day_assignments || null,
    irm: event.irm === '' || event.irm === undefined || event.irm === null ? null : Number(event.irm),
    rain_info: event.rainInfo || null,
    history: event.history || null,
    source: event.source || 'app',
    source_event_id: event.sourceEventId || null,
    active: event.active !== false,
    updated_at: new Date().toISOString()
  };
}

function supabaseRowToEvent(row = {}) {
  return {
    id: row.client_event_id || row.id,
    supabaseId: row.id,
    source: row.source || '',
    sourceEventId: row.source_event_id || null,
    date: row.date,
    endDate: row.end_date || null,
    title: row.title,
    canonicalSchool: normalizeImportedCanonicalSchool(row),
    schoolId: row.school_id || null,
    type: normalizeImportedEventType(row),
    status: row.status || 'Scheduled',
    photographers: row.photographers || [],
    assistants: row.assistants || [],
    noAssistant: Boolean(row.no_assistant),
    requiredPhotographers: row.required_photographers ?? null,
    requiredAssistants: row.required_assistants ?? null,
    scheduleLiveDayAssignments: row.schedule_live_day_assignments || {},
    features: [],
    irm: row.irm ?? null,
    time: row.time || 'TBD',
    arrivalTime: row.arrival_time || '',
    notes: row.picture_day_info || '',
    noteAttribution: normalizeAttribution(row.picture_day_info_attribution),
    rainInfo: row.rain_info || '',
    history: row.history || '',
    source: row.source || 'supabase',
    sourceEventId: row.source_event_id || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || row.created_at || null,
    active: row.active !== false,
    noFallSchedulingFall2026: Boolean(row.no_fall_scheduling_fall_2026)
  };
}


function supabaseRowToSchoolAcquisition(row = {}) {
  return {
    id: row.id,
    schoolName: row.school_name || '',
    district: row.district || '',
    mailingAddress: row.mailing_address || '',
    otherContact: row.other_contact || '',
    reachedOutBy: Array.isArray(row.reached_out_by) ? row.reached_out_by.filter(Boolean) : [],
    notes: row.notes || '',
    createdBy: row.created_by || '',
    updatedBy: row.updated_by || '',
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || ''
  };
}

function normalizeAcquisitionOutreachNames(names = []) {
  return Array.from(new Set((names || []).map(name => String(name || '').trim()).filter(Boolean)));
}

function SchoolAcquisitionModal({ acquisition = null, photographers = [], onClose, onSave }) {
  const [schoolName, setSchoolName] = useState(acquisition?.schoolName || '');
  const [district, setDistrict] = useState(acquisition?.district || '');
  const [mailingAddress, setMailingAddress] = useState(acquisition?.mailingAddress || '');
  const [otherContact, setOtherContact] = useState(acquisition?.otherContact || '');
  const [reachedOutBy, setReachedOutBy] = useState(normalizeAcquisitionOutreachNames(acquisition?.reachedOutBy || []));
  const [notes, setNotes] = useState(acquisition?.notes || '');
  const [saving, setSaving] = useState(false);
  const outreachOptions = useMemo(() => Array.from(new Set([
    ...(photographers || []).map(name => String(name || '').trim()).filter(Boolean),
    ...normalizeAcquisitionOutreachNames(acquisition?.reachedOutBy || [])
  ])).sort((a, b) => a.localeCompare(b)), [photographers, acquisition]);

  const toggleOutreach = (name) => {
    setReachedOutBy(prev => prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!schoolName.trim()) return;
    setSaving(true);
    const saved = await onSave?.({
      ...(acquisition || {}),
      schoolName: schoolName.trim(),
      district: district.trim(),
      mailingAddress: mailingAddress.trim(),
      otherContact: otherContact.trim(),
      reachedOutBy: normalizeAcquisitionOutreachNames(reachedOutBy),
      notes: notes.trim()
    });
    setSaving(false);
    if (saved !== false) onClose?.();
  };

  return (
    <motion.div className="fixed inset-0 z-[80] flex items-center justify-center bg-zinc-950/35 p-3 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.form onSubmit={submit} onClick={(event) => event.stopPropagation()} className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-[2rem] border border-zinc-200 bg-[#F8FAF7] p-4 shadow-2xl sm:p-6" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 16, opacity: 0 }}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.18em] text-zinc-500">School Acquisitions</div>
            <h2 className="mt-1 text-2xl font-black text-zinc-950">{acquisition ? 'Edit prospective school' : 'Add prospective school'}</h2>
            <p className="mt-1 text-sm text-zinc-600">This record is kept completely separate from the canonical School List.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500 shadow-sm hover:text-zinc-900" aria-label="Close"><X size={18} /></button>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="sm:col-span-1">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">School Name</div>
            <input required value={schoolName} onChange={(event) => setSchoolName(event.target.value)} className="mt-1.5 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-semibold outline-none ring-sage/30 focus:ring-4" />
          </label>
          <label className="sm:col-span-1">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">District</div>
            <input value={district} onChange={(event) => setDistrict(event.target.value)} className="mt-1.5 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none ring-sage/30 focus:ring-4" />
          </label>
          <label className="sm:col-span-2">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Mailing Address</div>
            <input value={mailingAddress} onChange={(event) => setMailingAddress(event.target.value)} className="mt-1.5 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none ring-sage/30 focus:ring-4" />
          </label>
          <label className="sm:col-span-2">
            <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Other Contact</div>
            <input value={otherContact} onChange={(event) => setOtherContact(event.target.value)} placeholder="Email, phone, website, contact name, etc." className="mt-1.5 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none ring-sage/30 focus:ring-4" />
          </label>
        </div>

        <div className="mt-5">
          <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Who Reached Out</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {outreachOptions.map(name => {
              const selected = reachedOutBy.includes(name);
              return (
                <button key={name} type="button" onClick={() => toggleOutreach(name)} className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${selected ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>{name}</button>
              );
            })}
            {!outreachOptions.length ? <span className="text-sm text-zinc-500">No active photographers are available.</span> : null}
          </div>
        </div>

        <label className="mt-5 block">
          <div className="text-xs font-black uppercase tracking-wide text-zinc-500">Notes</div>
          <textarea rows={5} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Contact attempts, response, follow-up details, links, etc." className="mt-1.5 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none ring-sage/30 focus:ring-4" />
        </label>

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-bold text-zinc-700 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={saving || !schoolName.trim()} className="rounded-2xl bg-zinc-900 px-5 py-2.5 text-sm font-black text-white shadow-sm disabled:bg-zinc-300">{saving ? 'Saving...' : acquisition ? 'Save Changes' : 'Add to Acquisitions'}</button>
        </div>
      </motion.form>
    </motion.div>
  );
}

function SchoolAcquisitionsSection({ photographers = [], authEmail = '', canEdit = true, canRemove = false }) {
  const [acquisitions, setAcquisitions] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [removingId, setRemovingId] = useState('');

  const loadAcquisitions = async () => {
    if (!hasSupabaseEnv()) {
      setLoading(false);
      setMessage('Supabase is not connected, so the shared Acquisitions list cannot be loaded.');
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      setLoading(false);
      setMessage('Supabase client was not available for School Acquisitions.');
      return;
    }
    setLoading(true);
    const { data, error } = await supabase
      .from('school_acquisitions')
      .select('*')
      .order('district', { ascending: true })
      .order('school_name', { ascending: true });
    if (error) {
      setMessage(`Could not load School Acquisitions: ${error.message}. Run supabase/v2_02_school_acquisitions.sql if this feature has not been installed yet.`);
      setLoading(false);
      return;
    }
    setAcquisitions((data || []).map(supabaseRowToSchoolAcquisition));
    setMessage('');
    setLoading(false);
  };

  useEffect(() => {
    loadAcquisitions();
  }, []);

  const saveAcquisition = async (values) => {
    if (!canEdit) return false;
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected. No Acquisition changes were saved.');
      return false;
    }
    const payload = {
      school_name: String(values.schoolName || '').trim(),
      district: String(values.district || '').trim(),
      mailing_address: String(values.mailingAddress || '').trim(),
      other_contact: String(values.otherContact || '').trim(),
      reached_out_by: normalizeAcquisitionOutreachNames(values.reachedOutBy || []),
      notes: String(values.notes || '').trim(),
      updated_by: authEmail || null,
      updated_at: new Date().toISOString()
    };
    if (!payload.school_name) {
      setMessage('School Name is required. No Acquisition changes were saved.');
      return false;
    }

    const isEditing = Boolean(values.id);
    const result = isEditing
      ? await supabase.from('school_acquisitions').update(payload).eq('id', values.id).select().single()
      : await supabase.from('school_acquisitions').insert({ ...payload, created_by: authEmail || null }).select().single();

    if (result.error) {
      setMessage(`Could not ${isEditing ? 'update' : 'add'} Acquisition: ${result.error.message}`);
      return false;
    }
    const saved = supabaseRowToSchoolAcquisition(result.data);
    setAcquisitions(prev => {
      const without = (prev || []).filter(item => item.id !== saved.id);
      return [...without, saved].sort((a, b) => `${a.district}\n${a.schoolName}`.localeCompare(`${b.district}\n${b.schoolName}`));
    });
    setMessage(`${saved.schoolName} ${isEditing ? 'updated' : 'added'} in the shared Acquisitions list.`);
    return true;
  };

  const removeAcquisition = async (acquisition) => {
    if (!canRemove || !acquisition?.id) return;
    if (typeof window !== 'undefined' && !window.confirm(`Remove ${acquisition.schoolName} from the Acquisitions list? This does not affect the School List.`)) return;
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected. Nothing was removed.');
      return;
    }
    setRemovingId(acquisition.id);
    const { error } = await supabase.from('school_acquisitions').delete().eq('id', acquisition.id);
    setRemovingId('');
    if (error) {
      setMessage(`Could not remove Acquisition: ${error.message}`);
      return;
    }
    setAcquisitions(prev => (prev || []).filter(item => item.id !== acquisition.id));
    setMessage(`${acquisition.schoolName} removed from Acquisitions. The canonical School List was not changed.`);
  };

  const exportAcquisitionsCsv = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const rows = [...(acquisitions || [])].sort((a, b) => `${a.district}\n${a.schoolName}`.localeCompare(`${b.district}\n${b.schoolName}`));
    if (!rows.length) {
      setMessage('There are no School Acquisitions to export yet.');
      return;
    }

    const csvCell = (value = '') => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['School Name', 'District', 'Mailing Address', 'Other Contact', 'Who Reached Out', 'Notes'];
    const lines = [
      header.map(csvCell).join(','),
      ...rows.map(item => [
        item.schoolName,
        item.district,
        item.mailingAddress,
        item.otherContact,
        (item.reachedOutBy || []).join('; '),
        item.notes
      ].map(csvCell).join(','))
    ];

    const now = new Date();
    const dateStamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0')
    ].join('-');
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `School_Acquisitions_${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const rows = [...(acquisitions || [])].sort((a, b) => `${a.district}\n${a.schoolName}`.localeCompare(`${b.district}\n${b.schoolName}`));
    if (!q) return rows;
    return rows.filter(item => [item.schoolName, item.district, item.mailingAddress, item.otherContact, ...(item.reachedOutBy || []), item.notes].filter(Boolean).join('\n').toLowerCase().includes(q));
  }, [acquisitions, q]);

  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-3 shadow-sm sm:p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-black text-zinc-950">School Acquisitions</h2>
            <Pill className="border-zinc-200 bg-white text-zinc-700">{acquisitions.length}</Pill>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-zinc-600">Prospective schools only. This shared list is stored separately and never becomes part of the canonical School List or Carrie View automatically.</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={exportAcquisitionsCsv} disabled={loading || !acquisitions.length} className="inline-flex items-center justify-center rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-black text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40">Export CSV</button>
          {canEdit ? (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center justify-center gap-1.5 rounded-2xl bg-zinc-900 px-4 py-2.5 text-sm font-black text-white shadow-sm hover:bg-zinc-800"><Plus size={16} /> Add Acquisition</button>
          ) : null}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search acquisitions..." className="w-full rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm outline-none ring-sage/30 focus:ring-4 sm:max-w-md" />
        <button type="button" onClick={loadAcquisitions} className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-50">Reload</button>
      </div>

      {message ? <div className="mt-3 rounded-2xl border border-zinc-200 bg-cream/70 px-3 py-2 text-sm text-zinc-700">{message}</div> : null}
      {loading ? <div className="mt-4 rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-5 text-center text-sm font-semibold text-zinc-500">Loading shared Acquisitions...</div> : null}

      {!loading ? (
        <>
          <div className="mt-4 hidden overflow-hidden rounded-2xl border border-zinc-200 bg-white xl:block">
            <table className="w-full table-fixed text-left">
              <colgroup>
                <col className="w-[12%]" />
                <col className="w-[9%]" />
                <col className="w-[14%]" />
                <col className="w-[12%]" />
                <col className="w-[14%]" />
                <col className={canEdit ? 'w-[27%]' : 'w-[39%]'} />
                {canEdit ? <col className="w-[12%]" /> : null}
              </colgroup>
              <thead className="bg-zinc-50 text-[11px] font-black uppercase tracking-wide text-zinc-500">
                <tr>
                  <th className="px-3 py-2.5">School</th>
                  <th className="px-3 py-2.5">District</th>
                  <th className="px-3 py-2.5">Mailing Address</th>
                  <th className="px-3 py-2.5">Other Contact</th>
                  <th className="px-3 py-2.5">Who Reached Out</th>
                  <th className="px-3 py-2.5">Notes</th>
                  {canEdit ? <th className="border-l border-zinc-200 bg-zinc-50 px-3 py-2.5 text-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {filtered.map(item => (
                  <tr key={item.id} className="align-top text-sm text-zinc-700">
                    <td className="break-words px-3 py-3 font-black text-zinc-950">{item.schoolName}</td>
                    <td className="break-words px-3 py-3 font-semibold">{item.district || '—'}</td>
                    <td className="break-words px-3 py-3">{item.mailingAddress || '—'}</td>
                    <td className="break-words px-3 py-3">{item.otherContact ? <LinkifiedText text={item.otherContact} className="break-words text-sm" /> : '—'}</td>
                    <td className="px-3 py-3">
                      {item.reachedOutBy?.length ? <div className="flex flex-wrap gap-1">{item.reachedOutBy.map(name => <Pill key={name} className="border-[#AEBB9E] bg-[#DDE8D2]/70 text-xs text-zinc-800">{name}</Pill>)}</div> : <span className="font-semibold text-amber-700">No outreach yet</span>}
                    </td>
                    <td className="break-words px-3 py-3">{item.notes ? <LinkifiedText text={item.notes} className="break-words text-sm leading-6" /> : <span className="text-zinc-400">—</span>}</td>
                    {canEdit ? (
                      <td className="border-l border-zinc-100 bg-white px-3 py-3 text-right">
                        <div className="flex flex-col items-stretch gap-1.5">
                          <button type="button" onClick={() => setEditing(item)} className="inline-flex items-center justify-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs font-bold text-zinc-700 shadow-sm hover:bg-zinc-50 hover:text-zinc-950" aria-label={`Edit ${item.schoolName}`} title="Edit"><Pencil size={14} /> Edit</button>
                          {canRemove ? <button type="button" onClick={() => removeAcquisition(item)} disabled={removingId === item.id} className="inline-flex items-center justify-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs font-bold text-rose-600 shadow-sm hover:bg-rose-50 disabled:opacity-40" aria-label={`Remove ${item.schoolName}`} title="Remove"><Trash2 size={14} /> Remove</button> : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {!filtered.length ? <tr><td colSpan={canEdit ? 7 : 6} className="px-3 py-8 text-center text-sm font-semibold text-zinc-500">No acquisitions match that search.</td></tr> : null}
              </tbody>
            </table>
          </div>

          <div className="mt-4 space-y-2 xl:hidden">
            {filtered.map(item => (
              <article key={item.id} className="rounded-2xl border border-zinc-200 bg-white p-3 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-black text-zinc-950">{item.schoolName}</h3>
                    <div className="mt-0.5 text-xs font-semibold text-zinc-500">{item.district || 'District not entered'}</div>
                  </div>
                  {canEdit ? <button type="button" onClick={() => setEditing(item)} className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs font-bold text-zinc-700 shadow-sm"><Pencil size={14} /> Edit</button> : null}
                </div>
                {item.mailingAddress ? <div className="mt-3 text-sm text-zinc-700">{item.mailingAddress}</div> : null}
                {item.otherContact ? <LinkifiedText text={item.otherContact} className="mt-2 text-sm" /> : null}
                <div className="mt-3 flex flex-wrap gap-1.5">{item.reachedOutBy?.length ? item.reachedOutBy.map(name => <Pill key={name} className="border-[#AEBB9E] bg-[#DDE8D2]/70 text-xs text-zinc-800">{name}</Pill>) : <span className="text-xs font-black text-amber-700">No outreach yet</span>}</div>
                {item.notes ? <LinkifiedText text={item.notes} className="mt-3 rounded-xl bg-zinc-50 p-2.5 text-sm text-zinc-700" /> : null}
                {canRemove ? <button type="button" onClick={() => removeAcquisition(item)} disabled={removingId === item.id} className="mt-3 text-xs font-bold text-rose-600 disabled:opacity-40">Remove from Acquisitions</button> : null}
              </article>
            ))}
            {!filtered.length ? <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-5 text-center text-sm font-semibold text-zinc-500">No acquisitions match that search.</div> : null}
          </div>
        </>
      ) : null}

      <AnimatePresence>
        {adding ? <SchoolAcquisitionModal photographers={photographers} onClose={() => setAdding(false)} onSave={saveAcquisition} /> : null}
        {editing ? <SchoolAcquisitionModal acquisition={editing} photographers={photographers} onClose={() => setEditing(null)} onSave={saveAcquisition} /> : null}
      </AnimatePresence>
    </section>
  );
}

function SchoolPages({ query, onClickEvent, events, selectedName, setSelectedName, schools, setSchools, reloadSchools, schoolsMessage, authEmail, photographers = [], canEditSchools = true, canMergeSchools = true, canEditAcquisitions = true, canRemoveAcquisitions = false }) {
  const [schoolListQuery, setSchoolListQuery] = useState('');
  const q = (schoolListQuery || query).trim().toLowerCase();
  const [editingSchool, setEditingSchool] = useState(null);
  const [mergingSchool, setMergingSchool] = useState(null);
  const [addingSchool, setAddingSchool] = useState(false);
  const [message, setMessage] = useState('');
  const [mobileSchoolOpen, setMobileSchoolOpen] = useState(false);

  useEffect(() => {
    if (selectedName) setMobileSchoolOpen(true);
  }, [selectedName]);

  const mergedSourcesByTarget = useMemo(() => {
    const map = {};
    (schools || []).forEach((school) => {
      if (school?.mergedInto) {
        map[school.mergedInto] ||= [];
        map[school.mergedInto].push(school.originalName || school.name);
      }
    });
    return map;
  }, [schools]);

  const activeSchools = useMemo(() => (schools || [])
    .filter(school => school.active !== false && !school.mergedInto)
    .map(school => {
      const mergedFrom = mergedSourcesByTarget[school.originalName || school.name] || [];
      const mergedSourceSchools = mergedFrom.map(name => (schools || []).find(item => (item.originalName || item.name) === name)).filter(Boolean);
      const mergedNotes = mergedSourceSchools.map(item => item.notes).filter(Boolean);
      const mergedImages = mergedSourceSchools.flatMap(item => item.referenceImages || []);
      const notes = [school.notes, ...mergedNotes.map((note, index) => `Merged from ${mergedSourceSchools[index]?.name || mergedFrom[index]}:\n${note}`)].filter(Boolean).join('\n\n');

      return {
        ...school,
        notes,
        referenceImages: [...(school.referenceImages || []), ...mergedImages],
        imageSchoolIds: [school.id, ...mergedSourceSchools.map(item => item.id)].filter(Boolean),
        mergedFrom: mergedSourceSchools.map(item => item.name),
        history: getSchoolHistoryForSchool(school, mergedSourceSchools, events)
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name)), [events, schools, mergedSourcesByTarget]);

  const filtered = q ? activeSchools.filter(school => [school.name, school.notes, school.address, school.city, school.contactFirst, school.contactLast, school.contactEmail, school.secondaryContactFirst, school.secondaryContactLast, school.secondaryContactEmail, ...school.history.map(e => `${e.title} ${e.notes}`)].join(' ').toLowerCase().includes(q)) : activeSchools;
  const selected = activeSchools.find(school => school.name === selectedName || school.originalName === selectedName) || resolveSchoolListMatch(selectedName, activeSchools) || filtered[0] || null;

  const saveSchool = async (originalName, values, options = {}) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      const msg = 'Supabase is not connected yet. School edits cannot be saved.';
      setMessage(msg);
      if (typeof window !== 'undefined') window.alert(msg);
      return false;
    }

    try {
      const isCreating = options.mode === 'create';
      const requestedIdentityKey = normalizeSchoolMatchKey(values?.originalName || values?.name || originalName);
      const existingSchool = (schools || []).find(school =>
        (values?.id && school.id === values.id) ||
        normalizeSchoolMatchKey(school.originalName || school.name) === requestedIdentityKey
      ) || null;

      // Adding a school is deliberately separate from editing one. A create must
      // never turn into an update/upsert of a similarly named canonical row.
      if (isCreating && existingSchool) {
        const msg = `A School List row named “${existingSchool.name || existingSchool.originalName}” already exists. No new row was created and the existing row was not changed.`;
        setMessage(msg);
        if (typeof window !== 'undefined') window.alert(msg);
        return false;
      }

      const previous = isCreating ? {} : (existingSchool || {});
    const newNote = String(values.newNote || '').trim();
    const { newNote: _discardNewNote, ...cleanValues } = values;
    const nextSchool = {
      ...previous,
      ...cleanValues,
      originalName,
      // v1.06: School List notes now persist to the existing Supabase `notes` column.
      // This preserves any imported School Log notes and appends new user notes instead of
      // relying only on noteAttribution, which made notes vulnerable to appearing missing.
      notes: newNote ? appendPlainSchoolNote(previous.notes || cleanValues.notes || '', authEmail, newNote) : (cleanValues.notes ?? previous.notes ?? ''),
      noteAttribution: newNote ? appendNoteHistory(previous.noteAttribution || cleanValues.noteAttribution, authEmail, newNote) : (previous.noteAttribution || cleanValues.noteAttribution || null)
    };
    const row = buildSafeSchoolUpdateRow(previous, nextSchool);

    // Existing schools remain exact-ID updates. Brand-new schools use an
    // insert-only path and must return a canonical Supabase row with its generated
    // id. There is intentionally no name-based update and no upsert fallback.
    const result = await runSchoolMutationWithColumnFallback(
      async (payload) => {
        if (isCreating) {
          return await supabase.from('schools').insert(payload).select().single();
        }
        if (!previous.id) {
          return { data: null, error: { message: 'Canonical School List row id is missing. Reload the School List before editing; no fallback upsert was attempted.' } };
        }
        return await supabase.from('schools').update(payload).eq('id', previous.id).select().single();
      },
      row,
      6,
      { protectedColumns: ['original_name', 'name', 'notes', 'address', 'contact_first', 'contact_last', 'contact_email', 'merged_into', 'active'] }
    );

    const { data, error, removedColumns } = result;

    if (error) {
      const msg = `Could not save school: ${error.message}`;
      setMessage(msg);
      if (typeof window !== 'undefined') window.alert(msg);
      return false;
    }

    const savedSchool = supabaseRowToSchool(data);
    if (!savedSchool.id) {
      const msg = isCreating
        ? 'Supabase did not return a canonical id for the new School List row. The row was not added to the local list; reload before trying again.'
        : 'Supabase did not return the canonical School List row id after saving. Reload before editing again.';
      setMessage(msg);
      if (typeof window !== 'undefined') window.alert(msg);
      return false;
    }
    if (isCreating && (savedSchool.active === false || savedSchool.mergedInto)) {
      const msg = 'The new School List row was returned in an unexpected inactive or merged state. Reload the School List and review the row before continuing.';
      setMessage(msg);
      if (typeof window !== 'undefined') window.alert(msg);
      return false;
    }
    setSchools(prev => {
      const without = (prev || []).filter(school => {
        if (savedSchool.id && school.id) return school.id !== savedSchool.id;
        return (school.originalName || school.name) !== originalName;
      });
      return [...without, savedSchool].sort((a, b) => a.name.localeCompare(b.name));
    });
    setSelectedName(savedSchool.name || originalName);
    setEditingSchool(null);
    setMessage(removedColumns?.length ? `${isCreating ? 'New school added' : 'School changes saved'} to Supabase. Skipped unavailable column${removedColumns.length === 1 ? '' : 's'}: ${removedColumns.join(', ')}.` : (isCreating ? 'New school added to Supabase and confirmed with a canonical row id.' : 'School changes saved to Supabase.'));
    return true;
    } catch (error) {
      const msg = `Could not save school: ${error?.message || 'Unknown error'}`;
      setMessage(msg);
      if (typeof window !== 'undefined') window.alert(msg);
      return false;
    }
  };

  const mergeSchool = async (sourceOriginalName, targetOriginalName) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected yet. School merges cannot be saved.');
      return;
    }

    const source = (schools || []).find(school => (school.originalName || school.name) === sourceOriginalName);
    if (!source) {
      setMessage('Could not find the source school to merge.');
      return;
    }

    const mergePayload = buildSchoolMergeRow(source, targetOriginalName);
    const { data, error, removedColumns } = await runSchoolMutationWithColumnFallback(
      async (payload) => source.id
        ? await supabase.from('schools').update(payload).eq('id', source.id).select().single()
        : await supabase.from('schools').update(payload).eq('original_name', sourceOriginalName).select().single(),
      mergePayload,
      6,
      { protectedColumns: ['merged_into', 'active'] }
    );

    if (error) {
      setMessage(`Could not merge school: ${error.message}`);
      return;
    }

    const savedSource = supabaseRowToSchool(data);
    if (savedSource.active !== false || savedSource.mergedInto !== targetOriginalName) {
      setMessage('Merge was not confirmed by Supabase. No local merge was applied. Please reload and try again.');
      return;
    }
    setSchools(prev => (prev || []).map(school => (school.originalName || school.name) === sourceOriginalName ? savedSource : school));
    const target = activeSchools.find(school => (school.originalName || school.name) === targetOriginalName);
    setSelectedName(target?.name || targetOriginalName);
    setMergingSchool(null);
    setMessage(`${source.name} merged into ${target?.name || targetOriginalName}.${removedColumns?.length ? ` Skipped unavailable column${removedColumns.length === 1 ? '' : 's'}: ${removedColumns.join(', ')}.` : ''}`);
  };

  return (
    <div className="max-w-full overflow-x-hidden space-y-3">
      {(schoolsMessage || message) ? (
        <div className="rounded-3xl border border-[#AEBB9E] bg-[#DDE8D2]/55 p-3 text-sm text-zinc-700 shadow-sm">
          {schoolsMessage ? <div>{schoolsMessage}</div> : null}
          {message ? <div>{message}</div> : null}
        </div>
      ) : null}
      <div className="md:hidden">
        {mobileSchoolOpen && selected ? (
          <MobileSchoolDetail
            school={selected}
            onBack={() => setMobileSchoolOpen(false)}
            onClickEvent={onClickEvent}
            onEdit={canEditSchools ? setEditingSchool : null}
            onMerge={canMergeSchools ? setMergingSchool : null}
          />
        ) : (
          <section className="flex h-[calc(100dvh-4.75rem)] min-h-[520px] max-w-full flex-col overflow-hidden rounded-[1.35rem] border border-zinc-200 bg-white/90 p-3 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-black text-zinc-950">Schools</h2>
              </div>
              <div className="flex items-center gap-2">
                {canEditSchools ? (
                  <button type="button" onClick={() => setAddingSchool(true)} className="inline-flex items-center justify-center gap-1 rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-3 py-1.5 text-xs font-black text-zinc-900 shadow-sm">
                    <Plus size={14} /> Add
                  </button>
                ) : null}
                <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">{filtered.length}</Pill>
              </div>
            </div>
            <div className="mt-3">
              <input
                type="text"
                value={schoolListQuery}
                onChange={(event) => setSchoolListQuery(event.target.value)}
                placeholder="Search schools, contacts, notes, history..."
                className="w-full rounded-2xl border border-zinc-200 bg-white/95 px-4 py-3 text-base font-semibold text-zinc-800 shadow-sm outline-none ring-sage/30 placeholder:text-zinc-400 focus:ring-4"
              />
            </div>
            <div className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 pb-3">
              {filtered.map(school => (
                <button
                  key={school.originalName || school.name}
                  type="button"
                  onClick={() => { setSelectedName(school.name); setMobileSchoolOpen(true); }}
                  className="w-full rounded-2xl border border-zinc-200 bg-cream/80 p-3 text-left shadow-sm transition active:scale-[0.99]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-black text-zinc-950">{school.name}</div>
                      <div className="mt-1 truncate text-xs font-semibold text-zinc-500">{[school.contactFirst, school.contactLast].filter(Boolean).join(' ') || school.city || 'School List record'}</div>
                    </div>
                    <ChevronRight size={16} className="mt-0.5 shrink-0 text-zinc-400" />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Pill className="border-zinc-200 bg-white text-[10px] text-zinc-600">{school.history.length} record{school.history.length === 1 ? '' : 's'}</Pill>
                    {school.irm ? <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-[10px] text-zinc-800">IRM {school.irm}</Pill> : null}
                    {school.mergedFrom?.length ? <Pill className="border-zinc-200 bg-white text-[10px] text-zinc-600">{school.mergedFrom.length} merged</Pill> : null}
                  </div>
                </button>
              ))}
              {!filtered.length ? <div className="rounded-2xl border border-dashed border-zinc-200 bg-cream/70 p-5 text-center text-sm font-semibold text-zinc-500">No schools match that search.</div> : null}
            </div>
          </section>
        )}
      </div>

      <div className="hidden items-start gap-4 md:grid xl:grid-cols-[340px_1fr]">
        <section className="flex max-h-[1000px] min-h-0 flex-col overflow-hidden rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm xl:sticky xl:top-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-zinc-950">School List</h2>
            <div className="flex items-center gap-2">
              {canEditSchools ? (
                <button type="button" onClick={() => setAddingSchool(true)} className="inline-flex items-center justify-center gap-1 rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-3 py-1.5 text-xs font-semibold text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]">
                  <Plus size={14} /> Add School
                </button>
              ) : null}
              <Pill className="border-[#AEBB9E] bg-[#DDE8D2] text-zinc-800">{filtered.length}</Pill>
            </div>
          </div>
          <p className="mt-1 text-sm text-zinc-600">Click a school to view imported schedule history. Edits now save to Supabase.</p>
          <div className="mt-4">
            <input
              type="text"
              value={schoolListQuery}
              onChange={(event) => setSchoolListQuery(event.target.value)}
              placeholder="Search this school list..."
              className="w-full rounded-2xl border border-zinc-200 bg-white/90 px-4 py-3 text-sm text-zinc-700 shadow-sm outline-none ring-sage/30 placeholder:text-zinc-400 focus:ring-4"
            />
          </div>

          <div className="mt-3 min-h-0 flex-1 space-y-2 overflow-auto pr-1 pb-3">
            {filtered.map(school => (
              <button key={school.originalName || school.name} onClick={() => setSelectedName(school.name)} className={`w-full rounded-2xl border p-3 text-left text-sm transition hover:bg-white ${selected?.originalName === school.originalName ? 'border-[#AEBB9E] bg-[#DDE8D2]/70' : 'border-zinc-200 bg-cream/75'}`}>
                <div className="font-semibold text-zinc-900">{school.name}</div>
                <div className="mt-1 text-xs text-zinc-500">{school.history.length} imported record{school.history.length === 1 ? '' : 's'}{school.irm ? ` · IRM ${school.irm}` : ''}{school.mergedFrom?.length ? ` · ${school.mergedFrom.length} merged` : ''}</div>
              </button>
            ))}
          </div>
        </section>
        <SchoolHistoryPanel school={selected} onClickEvent={onClickEvent} onEdit={canEditSchools ? setEditingSchool : null} onMerge={canMergeSchools ? setMergingSchool : null} scrollable />
      </div>
      <SchoolAcquisitionsSection photographers={photographers} authEmail={authEmail} canEdit={canEditAcquisitions} canRemove={canRemoveAcquisitions} />
      <AnimatePresence>
        {editingSchool && <EditSchoolModal school={editingSchool} onClose={() => setEditingSchool(null)} onSave={saveSchool} />}
        {addingSchool && <AddSchoolModal onClose={() => setAddingSchool(false)} onSave={async (schoolValues) => {
          const saved = await saveSchool(schoolValues.originalName || schoolValues.name, schoolValues, { mode: 'create' });
          if (saved !== false) setAddingSchool(false);
        }} />}
        {mergingSchool && <MergeSchoolModal sourceSchool={mergingSchool} schools={activeSchools} onClose={() => setMergingSchool(null)} onMerge={mergeSchool} />}
      </AnimatePresence>
    </div>
  );
}

function CalendarNavigator({ viewMode, month, setMonth, selectedDate, setSelectedDate, showKey = false, compact = false }) {
  const goToday = () => {
    const today = todayKey();
    setSelectedDate(today);
    setMonth(monthKey(today));
  };
  const move = (delta) => {
    if (viewMode === 'Month') {
      const nextMonth = addMonths(month, delta);
      setMonth(nextMonth);
      setSelectedDate(`${nextMonth}-01`);
      return;
    }
    const nextDate = addDays(selectedDate, viewMode === 'Week' ? delta * 7 : delta);
    setSelectedDate(nextDate);
    setMonth(monthKey(nextDate));
  };
  const { start, end } = weekBounds(selectedDate);
  const label = viewMode === 'Month' ? monthLabel(month) : viewMode === 'Week' ? `${shortDate(start)} – ${shortDate(end)}` : formatDate(selectedDate);
  return (
    <div className={`${compact ? 'mb-0' : 'mb-4'} flex flex-col items-center justify-center gap-3`}>
      <div className="grid w-full grid-cols-[38px_minmax(0,1fr)_38px] items-center gap-1.5 sm:flex sm:w-auto sm:justify-center sm:gap-2">
        <button type="button" onClick={() => move(-1)} className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-200 bg-white/85 text-zinc-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-white hover:shadow-soft sm:h-11 sm:w-11" aria-label="Previous"><ChevronLeft size={18} className="sm:hidden" /><ChevronLeft size={20} className="hidden sm:block" /></button>
        <div className="flex min-w-0 items-center justify-center gap-1.5 sm:gap-2">
          <div className="min-w-0 truncate rounded-full border border-zinc-200 bg-white/90 px-2.5 py-1.5 text-center text-xs font-semibold text-zinc-900 shadow-sm sm:min-w-[280px] sm:px-6 sm:py-2 sm:text-base">{label}</div>
          <button type="button" onClick={goToday} className="shrink-0 rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-2.5 py-1.5 text-xs font-semibold text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2] sm:px-4 sm:py-2 sm:text-sm">Today</button>
        </div>
        <button type="button" onClick={() => move(1)} className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-200 bg-white/85 text-zinc-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-white hover:shadow-soft sm:h-11 sm:w-11" aria-label="Next"><ChevronRight size={18} className="sm:hidden" /><ChevronRight size={20} className="hidden sm:block" /></button>
      </div>
      {showKey ? <CalendarColorKey /> : null}
    </div>
  );
}


function MobileView({ events, photographers, assistants = [], selectedDate, setSelectedDate, onClick }) {
  const fieldPhotographers = ['Stephanie', 'Matt', 'Molly', 'Beth', 'Andrew', 'Erin'];
  const staffOptions = Array.from(new Set([
    ...fieldPhotographers,
    ...uniqueCanonicalPhotographers(photographers || []),
    ...(assistants || []).filter(Boolean)
  ])).filter(Boolean).sort((a, b) => a.localeCompare(b));
  const [selectedStaff, setSelectedStaff] = useState('');
  const [viewMode, setViewMode] = useState('Day');
  const [staffScheduleCopied, setStaffScheduleCopied] = useState(false);
  const [plainViewMode, setPlainViewMode] = useState('Week');
  const [plainViewCopied, setPlainViewCopied] = useState(false);
  const plainViewCopyRef = useRef(null);

  const today = todayKey();
  const allActiveEvents = useMemo(() => (events || []).filter(event => event?.active !== false && !event?.removed), [events]);
  // Mobile View should mirror Overview WWPT and Staff Schedule coverage: all current, non-removed event types
  // (including Call or Meeting / Edit Day) are eligible to appear when dated/assigned.
  const productionEvents = useMemo(() => allActiveEvents, [allActiveEvents]);

  const todayEvents = productionEvents
    .filter(event => isDateInEventRange(event, today))
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));

  const staffScheduleRange = useMemo(() => {
    if (viewMode === 'Month') return getMonthDateRange(monthKey(selectedDate));
    if (viewMode === 'Week') return weekBounds(selectedDate);
    return { start: selectedDate, end: selectedDate };
  }, [selectedDate, viewMode]);

  const visibleEvents = useMemo(() => {
    const selected = String(selectedStaff || '').trim();
    const canonical = canonicalPhotographerName(selected);
    const selectedLower = selected.toLowerCase();
    if (!selected) return [];

    return productionEvents.flatMap(event => getEventDateKeysInRange(event, staffScheduleRange.start, staffScheduleRange.end)
      .filter(instanceDate => {
        const photographersForDay = getScheduleLivePhotographersForDate(event, instanceDate);
        const assistantsForDay = getScheduleLiveAssistantsForDate(event, instanceDate);
        const photogMatch = photographersForDay.includes(canonical);
        const assistantMatch = assistantsForDay.some(name => String(name || '').trim().toLowerCase() === selectedLower);
        return photogMatch || assistantMatch;
      })
      .map(instanceDate => ({ ...event, instanceDate }))
    ).sort((a, b) => String(a.instanceDate || a.date || '').localeCompare(String(b.instanceDate || b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || '')));
  }, [productionEvents, selectedStaff, staffScheduleRange]);

  const move = (delta) => {
    if (viewMode === 'Month') setSelectedDate(addDays(selectedDate, delta * 30));
    else if (viewMode === 'Week') setSelectedDate(addDays(selectedDate, delta * 7));
    else setSelectedDate(addDays(selectedDate, delta));
  };

  const staffScheduleLabel = viewMode === 'Month'
    ? monthLabel(monthKey(selectedDate))
    : viewMode === 'Week'
      ? `${shortDate(staffScheduleRange.start)} – ${shortDate(staffScheduleRange.end)}`
      : formatDate(selectedDate);

  const copyStaffSchedule = async () => {
    if (!String(selectedStaff || '').trim()) return;
    const header = `${selectedStaff} — ${staffScheduleLabel}`;
    const lines = visibleEvents.length
      ? visibleEvents.map(event => {
          const occurrenceDate = event.instanceDate || event.date || '';
          const timeLabel = getEventTimeLabel(event);
          return `${formatDate(occurrenceDate)} — ${event.title || 'Untitled Event'}${timeLabel ? ` — ${timeLabel}` : ''}`;
        })
      : ['No events scheduled.'];
    const text = [header, ...lines].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setStaffScheduleCopied(true);
      window.setTimeout(() => setStaffScheduleCopied(false), 1600);
    } catch (error) {
      window.prompt('Copy this schedule:', text);
    }
  };

  const movePlainView = (delta) => {
    if (plainViewMode === 'Month') setSelectedDate(addDays(selectedDate, delta * 30));
    else if (plainViewMode === 'Week') setSelectedDate(addDays(selectedDate, delta * 7));
    else setSelectedDate(addDays(selectedDate, delta));
  };

  const plainViewEvents = useMemo(() => {
    if (plainViewMode === 'Month') {
      const key = monthKey(selectedDate);
      const { start, end } = getMonthDateRange(key);
      return allActiveEvents.flatMap(event => getEventDateKeysInRange(event, start, end).map(instanceDate => ({ ...event, instanceDate })));
    }
    if (plainViewMode === 'Week') {
      const { start, end } = weekBounds(selectedDate);
      return allActiveEvents.flatMap(event => getEventDateKeysInRange(event, start, end).map(instanceDate => ({ ...event, instanceDate })));
    }
    return allActiveEvents.filter(event => isDateInEventRange(event, selectedDate)).map(event => ({ ...event, instanceDate: selectedDate }));
  }, [allActiveEvents, selectedDate, plainViewMode]);

  const sortedPlainViewEvents = useMemo(() => (plainViewEvents || [])
    .slice()
    .sort((a, b) => String(a.instanceDate || a.date || '').localeCompare(String(b.instanceDate || b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')) || String(a.title || '').localeCompare(String(b.title || ''))), [plainViewEvents]);

  const groupedPlainViewEvents = useMemo(() => {
    const map = new Map();
    sortedPlainViewEvents.forEach(event => {
      const key = event.instanceDate || event.date || todayKey();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(event);
    });
    return Array.from(map.entries());
  }, [sortedPlainViewEvents]);

  const plainViewLabel = plainViewMode === 'Month' ? monthLabel(monthKey(selectedDate)) : plainViewMode === 'Week' ? `${shortDate(weekBounds(selectedDate).start)} – ${shortDate(weekBounds(selectedDate).end)}` : formatDate(selectedDate);

  const copyPlainView = async () => {
    const text = plainViewCopyRef.current?.innerText || '';
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setPlainViewCopied(true);
      window.setTimeout(() => setPlainViewCopied(false), 1600);
    } catch (error) {
      // Preserve normal highlight/copy as the fallback when clipboard access is
      // unavailable (for example, browser permission restrictions).
      setPlainViewCopied(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-3 sm:max-w-2xl">
      <section className="rounded-[1.5rem] border border-[#AEBB9E] bg-[#DDE8D2]/55 p-3 shadow-sm sm:rounded-[2rem] sm:p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.18em] text-zinc-600">What We're Photographing Today</div>
            <div className="mt-0.5 text-sm font-black text-zinc-950 sm:text-lg">{formatDate(today)}</div>
          </div>
          <div className="rounded-full border border-white/80 bg-white/70 px-2.5 py-1 text-[11px] font-black text-zinc-600">{todayEvents.length}</div>
        </div>
        <div className="mt-2 space-y-1.5">
          {todayEvents.length ? todayEvents.map(event => (
            <button key={event.id} type="button" onClick={() => onClick(event)} className="w-full rounded-xl border border-white/70 bg-white/80 p-2 text-left shadow-sm sm:rounded-2xl sm:p-3">
              <div className="truncate text-sm font-bold text-zinc-950">{event.title}</div>
              <div className="mt-0.5 text-xs text-zinc-600">{getEventTimeLabel(event)}</div>
              <div className="mt-0.5 truncate text-[11px] font-semibold text-zinc-500">{compactCrewList(event, today).join(', ') || 'Staff TBD'}</div>
            </button>
          )) : <div className="rounded-xl border border-dashed border-white/80 bg-white/60 p-3 text-sm text-zinc-500">Nothing scheduled for today.</div>}
        </div>
      </section>

      <section className="rounded-[1.5rem] border border-zinc-200 bg-white/80 p-3 shadow-sm sm:rounded-[2rem] sm:p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs font-black uppercase tracking-[0.18em] text-zinc-500">Staff Schedule</div>
          <button type="button" onClick={copyStaffSchedule} disabled={!selectedStaff} className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-black text-zinc-600 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40">{staffScheduleCopied ? 'Copied' : 'Copy Schedule'}</button>
        </div>
        <select value={selectedStaff} onChange={(e) => setSelectedStaff(e.target.value)} className="mt-2 w-full rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-bold text-zinc-900 outline-none sm:py-3 sm:text-base">
          <option value="">Select staff member…</option>
          {staffOptions.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <div className="mt-3 grid grid-cols-3 rounded-2xl border border-zinc-200 bg-cream/80 p-1">
          {['Month', 'Week', 'Day'].map(mode => <button key={mode} type="button" onClick={() => setViewMode(mode)} className={`rounded-xl px-3 py-1.5 text-xs font-bold sm:py-2 sm:text-sm ${viewMode === mode ? 'bg-zinc-900 text-white' : 'text-zinc-600'}`}>{mode}</button>)}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <button type="button" onClick={() => move(-1)} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold sm:py-2 sm:text-sm">Prev</button>
          <button type="button" onClick={() => setSelectedDate(todayKey())} className="rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-3 py-1.5 text-xs font-black text-zinc-900 sm:py-2 sm:text-sm">Today</button>
          <div className="min-w-0 flex-1 text-center text-xs font-bold text-zinc-900 sm:text-sm">{viewMode === 'Month' ? monthLabel(monthKey(selectedDate)) : viewMode === 'Week' ? `${shortDate(weekBounds(selectedDate).start)} – ${shortDate(weekBounds(selectedDate).end)}` : formatDate(selectedDate)}</div>
          <button type="button" onClick={() => move(1)} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold sm:py-2 sm:text-sm">Next</button>
        </div>
        <div className="mt-3 space-y-1.5">
          {visibleEvents.length ? visibleEvents.map(event => {
            const occurrenceDate = event.instanceDate || event.date;
            return (
              <button key={`${event.id}-${occurrenceDate}`} type="button" onClick={() => onClick(event)} className="w-full rounded-xl border border-zinc-200 bg-white p-2 text-left shadow-sm sm:rounded-2xl sm:p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400 sm:text-xs">{formatDate(occurrenceDate)}</div>
                    <div className="mt-0.5 truncate text-sm font-black text-zinc-950 sm:text-base">{event.title}</div>
                    <div className="mt-0.5 text-xs text-zinc-600 sm:text-sm">{getEventTimeLabel(event)}</div>
                    <div className="mt-0.5 text-[11px] font-semibold text-zinc-500">Assistant: {formatAssistantAssignmentForDate(event, occurrenceDate)}</div>
                  </div>
                  <Pill className={`${TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'} text-[10px]`}>{event.type}</Pill>
                </div>
              </button>
            );
          }) : <div className="rounded-xl border border-dashed border-zinc-200 bg-cream/70 p-3 text-center text-sm text-zinc-500">{selectedStaff ? `No ${viewMode.toLowerCase()} events for ${selectedStaff}.` : 'Select a staff member above to view their schedule.'}</div>}
        </div>
      </section>

      <section className="rounded-[2rem] border border-zinc-200 bg-white/90 p-3 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.18em] text-zinc-500">Plain View</div>
            <div className="mt-1 text-sm font-semibold text-zinc-600">Spreadsheet-style production schedule.</div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={copyPlainView} className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-black text-zinc-600 transition hover:bg-zinc-50">{plainViewCopied ? 'Copied' : 'Copy Schedule'}</button>
            <div className="rounded-full border border-zinc-200 bg-cream/80 px-2.5 py-1 text-[11px] font-black text-zinc-500">{sortedPlainViewEvents.length}</div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-3 rounded-2xl border border-zinc-200 bg-cream/80 p-1">
          {['Day', 'Week', 'Month'].map(mode => <button key={mode} type="button" onClick={() => setPlainViewMode(mode)} className={`rounded-xl px-2 py-1.5 text-xs font-black ${plainViewMode === mode ? 'bg-zinc-900 text-white' : 'text-zinc-600'}`}>{mode}</button>)}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <button type="button" onClick={() => movePlainView(-1)} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-black">Prev</button>
          <button type="button" onClick={() => setSelectedDate(todayKey())} className="rounded-full border border-[#AEBB9E] bg-[#DDE8D2]/80 px-3 py-1.5 text-xs font-black text-zinc-900">Today</button>
          <div className="min-w-0 flex-1 text-center text-xs font-black text-zinc-900">{plainViewLabel}</div>
          <button type="button" onClick={() => movePlainView(1)} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-black">Next</button>
        </div>

        <div ref={plainViewCopyRef} className="mt-3 select-text overflow-hidden rounded-2xl border border-zinc-200 bg-white">
          <div className="grid grid-cols-[64px_1.8fr_1fr_1fr] border-b border-zinc-200 bg-zinc-50 text-[10px] font-black uppercase tracking-wide text-zinc-500">
            <div className="px-2 py-2">Date</div>
            <div className="px-2 py-2">Event</div>
            <div className="px-2 py-2">Photog</div>
            <div className="px-2 py-2">Assistant</div>
          </div>
          <div className="overflow-visible sm:max-h-[520px] sm:overflow-y-auto sm:overscroll-contain">
            {groupedPlainViewEvents.length ? groupedPlainViewEvents.map(([date, dayEvents]) => (
              <div key={date}>
                {plainViewMode !== 'Day' ? <div className="border-b border-zinc-100 bg-cream/80 px-2 py-1 text-[11px] font-black uppercase tracking-wide text-zinc-500">{formatDate(date)}</div> : null}
                {dayEvents.map(event => {
                  const occurrenceDate = event.instanceDate || date || event.date;
                  const photogs = formatPrimaryPhotographerList(getScheduleLivePhotographersForDate(event, occurrenceDate), 'TBD', event);
                  const assistantsLabel = formatAssistantAssignmentForDate(event, occurrenceDate);
                  return (
                    <div key={`${event.id}-${occurrenceDate}`} role="button" tabIndex={0} onClick={() => onClick(event)} onKeyDown={(keyEvent) => { if (keyEvent.key === 'Enter' || keyEvent.key === ' ') onClick(event); }} className="grid w-full cursor-pointer select-text grid-cols-[64px_1.8fr_1fr_1fr] border-b border-zinc-100 text-left text-xs transition hover:bg-[#DDE8D2]/45">
                      <div className="px-2 py-1.5 font-semibold italic text-zinc-600">{shortDate(event.instanceDate || date || event.date)}</div>
                      <div className="min-w-0 px-2 py-1.5">
                        <div className="truncate font-black text-zinc-950">{event.title}</div>
                      </div>
                      <div className="px-2 py-1.5 font-semibold text-zinc-800">{photogs}</div>
                      <div className="px-2 py-1.5 font-semibold text-zinc-800">{assistantsLabel}</div>
                    </div>
                  );
                })}
              </div>
            )) : <div className="p-4 text-center text-sm font-semibold text-zinc-500">No events in this {plainViewMode.toLowerCase()} view.</div>}
          </div>
        </div>
      </section>
    </div>
  );
}

const CALENDAR_FILTER_OPTIONS = [
  { value: 'all', label: 'All Events', shortLabel: 'All Events', types: null },
  { value: 'picture-days', label: 'Picture Days (Fall + Spring)', shortLabel: 'Picture Days', types: ['Fall Picture Day', 'Spring Picture Day'] },
  { value: 'fall-picture-days', label: 'Fall Picture Days', shortLabel: 'Fall Picture Days', types: ['Fall Picture Day'] },
  { value: 'spring-picture-days', label: 'Spring Picture Days', shortLabel: 'Spring Picture Days', types: ['Spring Picture Day'] },
  { value: 'makeups', label: 'Makeup Days', shortLabel: 'Makeup Days', types: ['Makeup Day'] },
  { value: 'sports', label: 'Sports', shortLabel: 'Sports', types: ['Sports'] },
  { value: 'seniors', label: 'Seniors', shortLabel: 'Seniors', types: ['Seniors'] },
  { value: 'sas', label: 'Studio Assigned Schools (SAS)', shortLabel: 'SAS', types: ['Studio Assigned Schools (SAS)'] },
  { value: 'special-events', label: 'Special Events / Headshots / Family Photos', shortLabel: 'Special Events / Headshots / Family Photos', types: ['Special Event', 'Headshots', 'Family Photos'] },
  { value: 'rain-dates', label: 'Rain Dates', shortLabel: 'Rain Dates', types: ['Rain Date'] },
  { value: 'school-holidays', label: 'School Holidays', shortLabel: 'School Holidays', types: ['School Holiday Calendar'] },
  { value: 'time-off-personal', label: 'Time Off / Personal Appointments', shortLabel: 'Time Off / Personal', types: ['Time Off', 'Personal Appointment'] },
  { value: 'calls-meetings', label: 'Calls / Meetings', shortLabel: 'Calls / Meetings', types: ['Call or Meeting'] },
  { value: 'edit-days', label: 'Edit Days', shortLabel: 'Edit Days', types: ['Edit Day'] },
  { value: 'photo-booths', label: 'Photo Booths', shortLabel: 'Photo Booths', types: ['Photo Booth'] }
];

function eventMatchesCalendarFilter(event = {}, filterValue = 'all') {
  const option = CALENDAR_FILTER_OPTIONS.find(item => item.value === filterValue) || CALENDAR_FILTER_OPTIONS[0];
  if (!option.types) return true;
  return option.types.includes(String(event?.type || '').trim());
}

// Match Tailwind's existing sm breakpoint. Only mount one calendar layout,
// so phones no longer render the heavyweight desktop month/week DOM invisibly.
const PHONE_CALENDAR_MEDIA = '(max-width: 639.98px)';
function subscribePhoneCalendar(callback) {
  const media = window.matchMedia(PHONE_CALENDAR_MEDIA);
  if (media.addEventListener) {
    media.addEventListener('change', callback);
    return () => media.removeEventListener('change', callback);
  }
  media.addListener(callback);
  return () => media.removeListener(callback);
}
function getPhoneCalendarSnapshot() {
  return typeof window !== 'undefined' && window.matchMedia(PHONE_CALENDAR_MEDIA).matches;
}
function getServerPhoneCalendarSnapshot() { return false; }

const PHONE_KEY_ITEMS = [
  ['Fall Picture Day', 'Fall'], ['Spring Picture Day', 'Spring'], ['Makeup Day', 'Makeup'], ['Sports', 'Sports'],
  ['Special Event', 'Events'], ['Studio Assigned Schools (SAS)', 'SAS'], ['Seniors', 'Seniors'], ['Rain Date', 'Rain Date'],
  ['Call or Meeting', 'Call or Meeting'], ['Edit Day', 'Edit Day'], ['Time Off', 'Time Off / Personal Appointment'],
  ['School Holiday Calendar', 'School Holiday Calendar'], ['Photo Booth', 'Photo Booth']
];

function PhoneCalendarKey() {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="rounded-xl border border-zinc-200 bg-white/85">
      <button type="button" onClick={() => setExpanded(open => !open)} aria-expanded={expanded} aria-controls={expanded ? 'phone-calendar-key-panel' : undefined} className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left">
        <span className="shrink-0 text-xs font-bold text-[#34482c]">Calendar Key</span>
        <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5" aria-hidden="true">
          {PHONE_KEY_ITEMS.slice(0, 6).map(([type]) => <span key={type} className={`h-2.5 w-2.5 shrink-0 rounded-full ${getPhoneCalendarTone(type).mark}`} />)}
        </span>
        <ChevronDown size={16} className={`shrink-0 text-zinc-500 transition ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {expanded ? <div id="phone-calendar-key-panel" className="flex flex-wrap gap-1.5 border-t border-zinc-100 p-2">
        {PHONE_KEY_ITEMS.map(([type, label]) => <span key={type} className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-semibold text-zinc-800 ${getPhoneCalendarTone(type).card}`}><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${getPhoneCalendarTone(type).mark}`} aria-hidden="true" />{type === 'Special Event' ? 'Special Events / Headshots / Family Photos' : type === 'Time Off' ? label : type}</span>)}
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-950"><span className="h-2 w-2 rounded-full bg-amber-500" /> Holiday</span>
      </div> : null}
    </div>
  );
}

function PhoneWeekAgenda({ events, rolloutEvents, date, onClick, rolloutCapacityOverrides, emptyMessage }) {
  const { start, end } = weekBounds(date);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const weekEvents = useMemo(() => events.filter(event => event?.date && event.date <= end && (event.endDate || event.date) >= start), [events, start, end]);
  const rollouts = getRolloutCountForDateRange(rolloutEvents, start, end);
  const weeklyCapacity = getWeeklyRolloutCapacity(start, rolloutCapacityOverrides);
  const tone = getCapacityTone(rollouts, weeklyCapacity);
  const photographerSummary = useMemo(() => getPhotographerRolloutSummaryForDateRange(rolloutEvents, start, end), [rolloutEvents, start, end]);
  return (
    <div className="space-y-3">
      <section className={`rounded-xl border p-3 ${tone.className}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-bold">Weekly Rollouts <span className="ml-1 text-base">{rollouts} / {weeklyCapacity}</span></div>
          <Pill className="border-current bg-white/60 text-current">{tone.label}</Pill>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/70"><div className={`h-full rounded-full ${tone.barClassName}`} style={{ width: `${Math.min(100, Math.round(rollouts / weeklyCapacity * 100))}%` }} /></div>
        <details className="mt-1.5 rounded-lg">
          <summary className="cursor-pointer py-1 text-xs font-semibold">Photographer load</summary>
          <div className="mt-1 space-y-1">
            {photographerSummary.length ? photographerSummary.map(([name, count]) => <div key={name} className="flex items-center justify-between gap-2 rounded-lg bg-white/60 px-2 py-1.5 text-xs"><span className="min-w-0 break-words font-medium">{name}</span><span className="shrink-0">{count} rollout{count === 1 ? '' : 's'}</span></div>) : <p className="text-xs">No photographers assigned this week yet.</p>}
          </div>
        </details>
      </section>
      {days.map(day => <PhoneDayAgenda key={day} date={day} events={weekEvents} onClick={onClick} emptyMessage={emptyMessage} />)}
    </div>
  );
}

function PhoneCalendarView({ viewMode, setViewMode, events, rolloutEvents, month, setMonth, selectedDate, setSelectedDate, onClick, onAddEvent, rolloutCapacityOverrides, calendarFilter, setCalendarFilter, selectedFilter, emptyMessage }) {
  const [filterOpen, setFilterOpen] = useState(false);
  const isFiltered = calendarFilter !== 'all';
  // Other existing views can update the shared selected date independently.
  // Stay in the displayed month; if needed use its first day until a date is chosen.
  const date = viewMode === 'Month' && monthKey(selectedDate) !== month ? `${month}-01` : selectedDate;
  const selectDate = (nextDate) => {
    setSelectedDate(nextDate);
    setMonth(monthKey(nextDate));
  };
  const move = (delta) => {
    if (viewMode === 'Month') selectDate(`${addMonths(month, delta)}-01`);
    else selectDate(addDays(date, viewMode === 'Week' ? delta * 7 : delta));
  };
  const changeMode = (mode) => {
    selectDate(date);
    setViewMode(mode);
  };
  const { start, end } = weekBounds(date);
  const compactDate = (value) => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const label = viewMode === 'Month' ? monthLabel(month) : viewMode === 'Week' ? `${compactDate(start)} – ${compactDate(end)}, ${end.slice(0, 4)}` : new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const controlClass = 'inline-flex h-11 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white/85 font-semibold text-zinc-700 active:bg-zinc-100';
  return (
    <div className="min-w-0 space-y-2 px-2.5">
      <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-1.5">
        <button type="button" onClick={() => move(-1)} aria-label={`Previous ${viewMode.toLowerCase()}`} className={controlClass}><ChevronLeft size={20} aria-hidden="true" /></button>
        <h2 className="flex min-h-11 min-w-0 items-center justify-center rounded-xl bg-[#DDE8D2] px-1.5 py-1 text-center text-[15px] font-bold leading-tight text-[#34482c]" aria-live="polite">{label}</h2>
        <button type="button" onClick={() => move(1)} aria-label={`Next ${viewMode.toLowerCase()}`} className={controlClass}><ChevronRight size={20} aria-hidden="true" /></button>
      </div>
      <div className="flex min-w-0 items-stretch gap-1.5">
        <button type="button" onClick={() => selectDate(todayKey())} className={`${controlClass} px-2.5 text-xs text-[#34482c]`}>Today</button>
        <div role="group" aria-label="Calendar view" className="grid min-w-0 flex-1 grid-cols-3 rounded-xl border border-zinc-200 bg-white/85 p-0.5">
          {['Month', 'Week', 'Day'].map(mode => <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => changeMode(mode)} className={`min-w-0 rounded-lg px-0.5 text-[12px] font-semibold ${viewMode === mode ? 'bg-[#597549] text-white' : 'text-zinc-700'}`}>{mode}</button>)}
        </div>
        <button type="button" aria-label="Filter calendar events" aria-expanded={filterOpen} aria-controls={filterOpen ? 'phone-calendar-filter-panel' : undefined} onClick={() => setFilterOpen(open => !open)} className={`relative w-11 ${controlClass} ${isFiltered ? '!border-amber-400 !bg-amber-100 !text-amber-950' : filterOpen ? '!border-[#AEBB9E] !bg-[#DDE8D2]' : ''}`}><SlidersHorizontal size={18} aria-hidden="true" />{isFiltered ? <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" /> : null}</button>
        {onAddEvent ? <button type="button" onClick={() => onAddEvent(date)} aria-label={`Add event on ${formatDate(date)}`} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#597549] text-white active:bg-[#405a34]"><Plus size={22} aria-hidden="true" /></button> : null}
      </div>
      {filterOpen ? <div id="phone-calendar-filter-panel" className="rounded-xl border border-zinc-200 bg-white p-2.5">
        <label htmlFor="phone-calendar-event-filter" className="mb-1 block text-xs font-semibold text-zinc-600">Show events</label>
        <select id="phone-calendar-event-filter" value={calendarFilter} onChange={event => { setCalendarFilter(event.target.value); setFilterOpen(false); }} className="min-h-11 w-full min-w-0 rounded-lg border border-zinc-300 bg-white px-2 text-base font-medium text-zinc-900">
          {CALENDAR_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div> : null}
      {isFiltered ? <div className="flex min-w-0 items-center gap-2 rounded-xl border border-amber-400 bg-amber-100 px-2.5 py-2 text-amber-950" role="status">
        <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1"><div className="text-xs font-bold leading-4">Filter mode: {selectedFilter.shortLabel}</div><div className="text-[11px] leading-4">Other events hidden · rollout totals unchanged.</div></div>
        <button type="button" onClick={() => { setCalendarFilter('all'); setFilterOpen(false); }} className="min-h-9 shrink-0 rounded-lg border border-amber-400 bg-white px-2 text-xs font-bold">Show All</button>
      </div> : null}
      <PhoneCalendarKey />
      {viewMode === 'Month' ? <MobileMonthView events={events} month={month} selectedDate={date} onSelectDate={selectDate} onClick={onClick} emptyMessage={emptyMessage} /> : null}
      {viewMode === 'Week' ? <PhoneWeekAgenda events={events} rolloutEvents={rolloutEvents} date={date} onClick={onClick} rolloutCapacityOverrides={rolloutCapacityOverrides} emptyMessage={emptyMessage} /> : null}
      {viewMode === 'Day' ? <PhoneDayAgenda date={date} events={events} onClick={onClick} showStaff emptyMessage={emptyMessage} /> : null}
    </div>
  );
}


function CalendarView({ viewMode, setViewMode, events, month, setMonth, selectedDate, setSelectedDate, onClick, onAddEvent, canEdit = true, rolloutCapacityOverrides = {} }) {
  const [calendarFilter, setCalendarFilter] = useState('all');
  const isPhone = useSyncExternalStore(subscribePhoneCalendar, getPhoneCalendarSnapshot, getServerPhoneCalendarSnapshot);
  const selectedFilter = CALENDAR_FILTER_OPTIONS.find(item => item.value === calendarFilter) || CALENDAR_FILTER_OPTIONS[0];
  const filteredEvents = useMemo(() => (events || []).filter(event => eventMatchesCalendarFilter(event, calendarFilter)), [events, calendarFilter]);
  const isCalendarFiltered = calendarFilter !== 'all';
  const filteredEmptyMessage = isCalendarFiltered ? `No ${selectedFilter.shortLabel} events match this view.` : '';
  const viewSwitcher = (
    <div className="grid w-full grid-cols-3 rounded-2xl border border-zinc-200 bg-white/80 p-1 shadow-sm sm:w-auto">
      {['Month', 'Week', 'Day'].map(mode => (
        <button key={mode} type="button" onClick={() => setViewMode(mode)} className={`rounded-xl px-4 py-2 text-sm font-medium transition ${viewMode === mode ? 'bg-zinc-900 text-white shadow-sm' : 'text-zinc-700 hover:bg-white'}`}>{mode}</button>
      ))}
    </div>
  );
  const addButton = canEdit ? (
    <button type="button" onClick={() => onAddEvent?.()} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:-translate-y-0.5 sm:gap-2 sm:rounded-2xl sm:px-4 sm:text-sm"><Plus size={14} className="sm:hidden" /><Plus size={16} className="hidden sm:block" /> <span className="sm:inline">Add</span><span className="hidden sm:inline"> Event</span></button>
  ) : null;

  if (isPhone) return (
    <PhoneCalendarView viewMode={viewMode} setViewMode={setViewMode} events={filteredEvents} rolloutEvents={events} month={month} setMonth={setMonth} selectedDate={selectedDate} setSelectedDate={setSelectedDate} onClick={onClick} onAddEvent={canEdit ? onAddEvent : null} rolloutCapacityOverrides={rolloutCapacityOverrides} calendarFilter={calendarFilter} setCalendarFilter={setCalendarFilter} selectedFilter={selectedFilter} emptyMessage={filteredEmptyMessage} />
  );

  return (
    <div className="space-y-4">
      <div className="hidden grid-cols-[1fr_auto_1fr] items-center gap-4 sm:grid">
        <div className="justify-self-start">{addButton}</div>
        <CalendarNavigator compact viewMode={viewMode} month={month} setMonth={setMonth} selectedDate={selectedDate} setSelectedDate={setSelectedDate} />
        <div className="justify-self-end">{viewSwitcher}</div>
      </div>

      <div className="px-1.5 sm:px-0">
        <div className={`mx-auto rounded-2xl border shadow-sm transition-all ${isCalendarFiltered ? 'max-w-3xl border-amber-400 bg-amber-50 ring-2 ring-amber-200/70' : 'max-w-xl border-zinc-200 bg-white/85'}`}>
          <div className="flex flex-col items-center justify-center gap-2 px-3 py-2.5 sm:flex-row sm:px-4">
            <label htmlFor="calendar-event-filter" className="shrink-0 text-xs font-black uppercase tracking-wide text-zinc-500">Show:</label>
            <select
              id="calendar-event-filter"
              value={calendarFilter}
              onChange={(event) => setCalendarFilter(event.target.value)}
              className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm font-black text-zinc-900 shadow-sm outline-none ring-[#AEBB9E]/30 focus:ring-4 sm:w-auto sm:min-w-[320px]"
              aria-label="Filter Calendar by event type"
            >
              {CALENDAR_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            {!isCalendarFiltered ? <span className="text-[11px] font-semibold text-zinc-500 sm:text-xs">All calendar events are visible.</span> : null}
          </div>

          {isCalendarFiltered ? (
            <div className="mx-2 mb-2 flex flex-col gap-2 rounded-xl border border-amber-400 bg-amber-100 px-3 py-2.5 text-amber-950 sm:mx-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertTriangle size={19} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-xs font-black uppercase tracking-[0.12em]">Filter Mode On</div>
                  <div className="mt-0.5 text-xs font-bold sm:text-sm">Only {selectedFilter.shortLabel} are shown. Other calendar events are intentionally hidden.</div>
                  <div className="mt-0.5 text-[10px] font-semibold text-amber-900 sm:text-[11px]">Calendar display only · rollout totals still use the complete schedule.</div>
                </div>
              </div>
              <button type="button" onClick={() => setCalendarFilter('all')} className="shrink-0 rounded-xl border border-amber-500 bg-white px-3.5 py-2 text-xs font-black text-zinc-950 shadow-sm transition hover:bg-amber-50">Show All Events</button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="px-1.5 sm:px-0"><CalendarColorKey /></div>
      {viewMode === 'Month' && <MonthView events={filteredEvents} month={month} onClick={onClick} selectedDate={selectedDate} setSelectedDate={setSelectedDate} setViewMode={setViewMode} onAddEvent={canEdit ? onAddEvent : null} emptyMessage={filteredEmptyMessage} />}
      {viewMode === 'Week' && <WeekView events={filteredEvents} rolloutEvents={events} selectedDate={selectedDate} onClick={onClick} rolloutCapacityOverrides={rolloutCapacityOverrides} />}
      {viewMode === 'Day' && <DayView events={filteredEvents} selectedDate={selectedDate} onClick={onClick} emptyMessage={filteredEmptyMessage} />}
    </div>
  );
}

function normalizeMemberName(value) {
  return value.trim().replace(/\s+/g, ' ');
}

const STAFF_ROLE_OPTIONS = [
  { value: 'photographer', label: 'Photographer' },
  { value: 'assistant', label: 'Assistant' },
  { value: 'admin', label: 'Admin' }
];

function displayStaffRole(role) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'photographer') return 'Photographer';
  if (clean === 'assistant') return 'Assistant';
  if (clean === 'admin') return 'Admin';
  return role || 'Staff';
}

function normalizeStaffKey(name = '') {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function groupStaffMembers(members = []) {
  const map = new Map();
  (members || []).forEach(member => {
    const name = normalizeMemberName(member.name || '');
    if (!name) return;
    const key = normalizeStaffKey(name);
    const existing = map.get(key) || {
      id: `staff-${key}`,
      name,
      title: '',
      email: '',
      phone: '',
      active: false,
      roles: [],
      roleRows: {},
      originalRows: []
    };
    const role = String(member.role || '').trim().toLowerCase() || 'staff';
    existing.name = existing.name || name;
    existing.title = existing.title || member.title || '';
    existing.email = existing.email || member.email || '';
    existing.phone = existing.phone || member.phone || member.cell || '';
    existing.active = existing.active || member.active !== false;
    if (role && !existing.roles.includes(role)) existing.roles.push(role);
    existing.roleRows[role] = member;
    existing.originalRows.push(member);
    map.set(key, existing);
  });
  return Array.from(map.values()).map(member => ({
    ...member,
    roles: member.roles.sort((a, b) => {
      const order = { photographer: 1, assistant: 2, admin: 3 };
      return (order[a] || 99) - (order[b] || 99);
    })
  })).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function displayStaffRoles(member = {}) {
  const roles = member.roles?.length ? member.roles : [member.role].filter(Boolean);
  const activeRoles = roles.filter(role => !member.roleRows?.[role] || member.roleRows?.[role]?.active !== false);
  return (activeRoles.length ? activeRoles : roles).map(displayStaffRole).join(', ') || 'Staff';
}

function builtInStaffMembers() {
  const rows = [
    ...uniqueCanonicalPhotographers(PHOTOGRAPHERS).map(name => ({ id: `builtin-photographer-${name}`, name, role: 'photographer', active: true })),
    ...ASSISTANTS.map(name => ({ id: `builtin-assistant-${name}`, name, role: 'assistant', active: true }))
  ];
  return rows.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function StaffDirectoryRow({ member }) {
  const phone = member.phone || member.cell || '';
  const email = member.email || '';
  return (
    <tr className={`${member.active === false ? 'bg-zinc-50 text-zinc-400' : 'text-zinc-900'}`}>
      <td className="whitespace-nowrap px-3 py-1.5 text-sm font-black">{member.name || 'Unnamed Staff Member'}</td>
      <td className="whitespace-nowrap px-3 py-1.5 text-xs">{phone ? <a href={`tel:${phone}`} className="font-semibold text-zinc-800 hover:underline">{phone}</a> : <span className="text-zinc-400">—</span>}</td>
      <td className="px-3 py-1.5 text-xs">{email ? <a href={`mailto:${email}`} className="font-semibold text-zinc-800 hover:underline">{email}</a> : <span className="text-zinc-400">—</span>}</td>
      <td className="px-3 py-1.5 text-xs font-bold text-zinc-600">{displayStaffRoles(member)}</td>
    </tr>
  );
}

function TeamMemberEditor({ title, description, members, value, setValue, role, saving, onSaveMember, onDeactivateMember }) {
  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-zinc-950">{title}</h2>
        <p className="mt-1 text-sm text-zinc-600">{description}</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSaveMember(role, value);
        }}
      >
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={`Add ${role === 'photographer' ? 'photographer' : 'assistant'}...`}
          className="min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-white/85 px-4 py-3 text-sm outline-none ring-sage/30 transition focus:ring-4"
        />
        <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-2xl bg-zinc-900 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:bg-zinc-400">
          <Plus size={16} /> Add
        </button>
      </form>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        {members.map(name => (
          <div key={name} className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-cream/80 px-3 py-2">
            <span className="text-sm font-medium text-zinc-900">{name}</span>
            <button type="button" disabled={saving} onClick={() => onDeactivateMember(role, name)} className="rounded-full p-2 text-zinc-400 transition hover:bg-white hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-50" aria-label={`Deactivate ${name}`} title="Deactivate, do not delete">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!members.length ? (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-3 text-sm text-zinc-500">No active {role === 'photographer' ? 'photographers' : 'assistants'} yet.</div>
        ) : null}
      </div>
    </section>
  );
}

function TeamMembers({ photographers, assistants, staffMembers = [], setPhotographers, setAssistants, reloadTeamMembers, teamMembersMessage }) {
  const [photographerInput, setPhotographerInput] = useState('');
  const [assistantInput, setAssistantInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [directoryQuery, setDirectoryQuery] = useState('');

  const activeStaffMembers = useMemo(() => {
    const rows = groupStaffMembers(staffMembers?.length ? staffMembers : builtInStaffMembers());
    return rows.filter(member => member.active !== false);
  }, [staffMembers]);

  const filteredStaffMembers = useMemo(() => {
    const q = directoryQuery.trim().toLowerCase();
    if (!q) return activeStaffMembers;
    return activeStaffMembers.filter(member => [member.name, member.email, member.phone, displayStaffRoles(member)].filter(Boolean).join('\n').toLowerCase().includes(q));
  }, [activeStaffMembers, directoryQuery]);


  const saveMember = async (role, value) => {
    const name = normalizeMemberName(value);
    if (!name) return;

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected yet. Team members cannot be saved to the database.');
      return;
    }

    setSaving(true);
    setMessage('');

    const { data: existing, error: lookupError } = await supabase
      .from('staff_members')
      .select('id')
      .eq('role', role)
      .eq('name', name)
      .limit(1);

    if (lookupError) {
      setSaving(false);
      setMessage(`Could not check team member: ${lookupError.message}`);
      return;
    }

    let error = null;

    if (existing?.length) {
      const result = await supabase
        .from('staff_members')
        .update({ active: true, updated_at: new Date().toISOString() })
        .eq('id', existing[0].id);
      error = result.error;
    } else {
      const result = await supabase
        .from('staff_members')
        .insert({ name, role, active: true });
      error = result.error;
    }

    setSaving(false);

    if (error) {
      setMessage(`Could not save team member: ${error.message}`);
      return;
    }

    if (role === 'photographer') setPhotographerInput('');
    else setAssistantInput('');

    await reloadTeamMembers?.();
    setMessage(`${name} is active as a ${role}.`);
  };

  const deactivateMember = async (role, name) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected yet. Team members cannot be deactivated.');
      return;
    }

    setSaving(true);
    setMessage('');

    const { error } = await supabase
      .from('staff_members')
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq('role', role)
      .eq('name', name);

    setSaving(false);

    if (error) {
      setMessage(`Could not deactivate team member: ${error.message}`);
      return;
    }

    if (role === 'photographer') setPhotographers(prev => prev.filter(item => item !== name));
    else setAssistants(prev => prev.filter(item => item !== name));

    await reloadTeamMembers?.();
    setMessage(`${name} was deactivated, not deleted. Historical assignments can still remain intact.`);
  };

  return (
    <div className="space-y-4">
      <section className="rounded-3xl border border-[#AEBB9E] bg-[#DDE8D2]/60 p-4 shadow-sm">
        <h2 className="text-lg font-semibold text-zinc-950">Team Members</h2>
        <p className="mt-1 text-sm text-zinc-700">Internal staff directory for quick phone, email, and scheduling-role lookup. Edit contact details from the Admin page.</p>
        {teamMembersMessage ? <p className="mt-3 rounded-2xl border border-zinc-200 bg-white/70 p-3 text-sm text-zinc-700">{teamMembersMessage}</p> : null}
        {message ? <p className="mt-3 rounded-2xl border border-zinc-200 bg-white/70 p-3 text-sm text-zinc-700">{message}</p> : null}
      </section>

      <section className="rounded-[2rem] border border-zinc-200 bg-white/70 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-lg font-black text-zinc-950">Staff Directory</h3>
            <p className="mt-1 text-sm text-zinc-600">Compact contact list for quick phone, email, and role lookup.</p>
          </div>
          <input value={directoryQuery} onChange={event => setDirectoryQuery(event.target.value)} placeholder="Search staff..." className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
        </div>
        <div className="mt-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white/80">
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[780px] text-left">
              <thead className="sticky top-0 z-10 bg-zinc-50 text-[11px] font-bold uppercase tracking-wide text-zinc-500">
                <tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Roles</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {filteredStaffMembers.map(member => <StaffDirectoryRow key={member.id || member.name} member={member} />)}
              </tbody>
            </table>
          </div>
          {!filteredStaffMembers.length ? <div className="border-t border-zinc-200 bg-cream/70 p-4 text-sm text-zinc-500">No active staff matched that search.</div> : null}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <TeamMemberEditor title="Photographers" description="Active photographers available for future scheduling." members={photographers} value={photographerInput} setValue={setPhotographerInput} role="photographer" saving={saving} onSaveMember={saveMember} onDeactivateMember={deactivateMember} />
        <TeamMemberEditor title="Assistants" description="Active assistants available for future scheduling." members={assistants} value={assistantInput} setValue={setAssistantInput} role="assistant" saving={saving} onSaveMember={saveMember} onDeactivateMember={deactivateMember} />
      </div>
    </div>
  );
}

function RecentlyAddedEventsModule({ events, onClick }) {
  const recentEvents = useMemo(() => {
    const cutoff = Date.now() - (7 * 24 * 60 * 60 * 1000);
    return (events || [])
      .filter(event => {
        if (!event?.createdAt) return false;
        const createdTime = new Date(event.createdAt).getTime();
        const isRecent = Number.isFinite(createdTime) && createdTime >= cutoff;
        const isManual = event.source === 'manual_app' || event.source === 'app' || String(event.id || '').startsWith('custom-');
        return isRecent && isManual && event.active !== false;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      ;
  }, [events]);

  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Recently Added Events</h2>
          <p className="mt-1 text-sm text-zinc-600">Manual events added to the calendar in the last 7 days.</p>
        </div>
        <Pill className="border-zinc-200 bg-white text-zinc-600">{recentEvents.length} recent</Pill>
      </div>

      <div className="mt-4 space-y-2 md:max-h-[504px] md:overflow-y-auto md:pr-1">
        {recentEvents.length ? recentEvents.map(event => (
          <button key={event.supabaseId || event.id} type="button" onClick={() => onClick?.(event)} className="block w-full rounded-2xl border border-zinc-200 bg-cream/75 p-3 text-left transition hover:bg-white hover:shadow-sm">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-zinc-950">{event.title}</div>
                <div className="mt-1 text-xs text-zinc-500">{formatDate(event.date)} · {getEventTimeLabel(event)}{event.canonicalSchool ? ` · ${event.canonicalSchool}` : ''}</div>
                <div className="mt-1 text-xs font-semibold text-zinc-600">Added {formatEventMetaDateTime((getEventAddedMeta(event) || {}).addedAt || event.createdAt) || 'recently'} by {(getEventAddedMeta(event) || {}).name || 'Before We Began Tracking'}</div>
              </div>
              <Pill className={TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}>{event.type}</Pill>
            </div>
          </button>
        )) : (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-4 text-center text-sm text-zinc-500">No manual events added in the last 7 days.</div>
        )}
      </div>
    </section>
  );
}


function getRecentlyModifiedSortTime(event = {}) {
  const edited = getEventLastEditedMeta(event);
  const modifiedValue = edited?.editedAt || event.updatedAt || '';
  const modifiedTime = new Date(modifiedValue).getTime();
  return Number.isFinite(modifiedTime) ? modifiedTime : 0;
}

function RecentlyModifiedEventsModule({ events, onClick }) {
  const modifiedEvents = useMemo(() => {
    const cutoff = Date.now() - (7 * 24 * 60 * 60 * 1000);
    return (events || [])
      .filter(event => {
        if (event.active === false) return false;
        const modifiedTime = getRecentlyModifiedSortTime(event);
        const createdTime = event.createdAt ? new Date(event.createdAt).getTime() : 0;
        const isRecent = modifiedTime >= cutoff;
        const notJustCreated = !Number.isFinite(createdTime) || Math.abs(modifiedTime - createdTime) > 60000;
        return isRecent && notJustCreated;
      })
      .sort((a, b) => getRecentlyModifiedSortTime(b) - getRecentlyModifiedSortTime(a))
      ;
  }, [events]);

  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Recently Modified Events</h2>
          <p className="mt-1 text-sm text-zinc-600">Events changed in the last 7 days. Use this to confirm edits hit the live Scheduler.</p>
        </div>
        <Pill className="border-zinc-200 bg-white text-zinc-600">{modifiedEvents.length} modified</Pill>
      </div>

      <div className="mt-4 space-y-2 md:max-h-[504px] md:overflow-y-auto md:pr-1">
        {modifiedEvents.length ? modifiedEvents.map(event => {
          const edited = getEventLastEditedMeta(event);
          const editedAt = edited?.editedAt || event.updatedAt;
          const editedName = (edited?.name || '').trim();
          const shouldShowEditor = editedName && editedName !== 'Before We Began Tracking';
          return (
            <button key={event.supabaseId || event.id} type="button" onClick={() => onClick?.(event)} className="block w-full rounded-2xl border border-zinc-200 bg-cream/75 p-3 text-left transition hover:bg-white hover:shadow-sm">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-zinc-950">{event.title}</div>
                  <div className="mt-1 text-xs text-zinc-500">{formatDate(event.date)} · {getEventTimeLabel(event)}{event.canonicalSchool ? ` · ${event.canonicalSchool}` : ''}</div>
                  <div className="mt-1 text-xs font-semibold text-zinc-600">Modified {formatEventMetaDateTime(editedAt) || 'recently'}{shouldShowEditor ? ` by ${editedName}` : ''}</div>
                </div>
                <Pill className={TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}>{event.type}</Pill>
              </div>
            </button>
          );
        }) : (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-4 text-center text-sm text-zinc-500">No events modified in the last 7 days.</div>
        )}
      </div>
    </section>
  );
}

function RemovedEventsModule({ events, onRestore, onPermanentDelete, canRestore = true, canPermanentDelete = false }) {
  const sortedRemovedEvents = useMemo(() => {
    return [...(events || [])].sort((a, b) => {
      const aTime = new Date(a.updatedAt || a.createdAt || a.date || 0).getTime();
      const bTime = new Date(b.updatedAt || b.createdAt || b.date || 0).getTime();
      return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    });
  }, [events]);

  return (
    <section className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Removed Events</h2>
          <p className="mt-1 text-sm text-zinc-600">A safety net for events removed from the calendar. Restore them here if needed.</p>
        </div>
        <Pill className="border-zinc-200 bg-white text-zinc-600">{sortedRemovedEvents.length} removed</Pill>
      </div>

      <div className="mt-4 space-y-2">
        {sortedRemovedEvents.length ? sortedRemovedEvents.slice(0, 8).map(event => (
          <div key={event.supabaseId || event.id} className="rounded-2xl border border-zinc-200 bg-cream/75 p-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap gap-2">
                  <Pill className={TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}>{event.type}</Pill>
                  {event.noAssistant ? <Pill className="border-zinc-200 bg-white text-zinc-700">No Assistant</Pill> : null}
                </div>
                <div className="mt-2 truncate text-sm font-semibold text-zinc-950">{event.title}</div>
                <div className="mt-1 text-xs text-zinc-500">{formatDate(event.date)} · {getEventTimeLabel(event)}{event.canonicalSchool ? ` · ${event.canonicalSchool}` : ''}</div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {canRestore ? <button type="button" onClick={() => onRestore(event)} className="rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/80 px-4 py-2 text-sm font-semibold text-zinc-900 shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]">Restore</button> : null}
                {canPermanentDelete ? <button type="button" onClick={() => onPermanentDelete?.(event)} className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-rose-100">Permanent Delete</button> : null}
              </div>
            </div>
          </div>
        )) : (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 p-4 text-center text-sm text-zinc-500">No removed events.</div>
        )}
      </div>

      {sortedRemovedEvents.length > 8 ? <div className="mt-3 text-xs text-zinc-500">Showing 8 most recently removed events.</div> : null}
    </section>
  );
}

function Drawer({ event, onClose, onViewSchool, onEditEvent, onDuplicateEvent, onRemoveEvent, onSavePictureDayNotes, authEmail = '', canRemove = true, canEdit = true, canEditNotes = false }) {
  const [editingNotesOnly, setEditingNotesOnly] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [newNoteDraft, setNewNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [eventChangeLog, setEventChangeLog] = useState([]);
  const [eventChangeLogLoading, setEventChangeLogLoading] = useState(false);
  const [eventChangeLogError, setEventChangeLogError] = useState('');
  const [showEventChangeHistory, setShowEventChangeHistory] = useState(false);

  useEffect(() => {
    setEditingNotesOnly(false);
    setNotesDraft(String(event?.notes || ''));
    setNewNoteDraft('');
    setAddingNote(false);
    setSavingNotes(false);
    setShowEventChangeHistory(false);
  }, [event?.id, event?.supabaseId]);

  useEffect(() => {
    let cancelled = false;
    async function loadEventChangeLog() {
      if (!event?.supabaseId) {
        setEventChangeLog([]);
        setEventChangeLogError('');
        return;
      }
      const supabase = createClient();
      if (!hasSupabaseEnv() || !supabase) return;
      setEventChangeLogLoading(true);
      setEventChangeLogError('');
      const { data, error } = await supabase
        .from('event_change_log')
        .select('id, event_id, changed_at, changed_by_email, changed_by_name, change_summary, changes')
        .eq('event_id', event.supabaseId)
        .order('changed_at', { ascending: false });
      if (cancelled) return;
      setEventChangeLogLoading(false);
      if (error) {
        console.warn('Could not load event change history', error);
        setEventChangeLog([]);
        setEventChangeLogError('Change History is unavailable. Run the included v1.91 SQL if it has not been installed yet.');
        return;
      }
      setEventChangeLog((data || []).map(normalizeEventChangeLogRow));
    }
    loadEventChangeLog();
    return () => { cancelled = true; };
  }, [event?.supabaseId, event?.updatedAt]);

  if (!event) return null;
  const addedMeta = getEventAddedMeta(event);
  const editedMeta = getEventLastEditedMeta(event);
  const latestAudit = eventChangeLog[0] || null;
  const latestAuditIsCreationOnly = Boolean(latestAudit?.changes?.length) && latestAudit.changes.every(change => change?.field === 'created');
  const createdByLabel = `${addedMeta.name}${addedMeta.addedAt ? ` · ${formatEventMetaDateTime(addedMeta.addedAt)}` : ''}`;
  const editedLabel = latestAudit && !latestAuditIsCreationOnly
    ? `${latestAudit.changedByName || displayNameFromEmail(latestAudit.changedByEmail || '')}${latestAudit.changedAt ? ` · ${formatEventMetaDateTime(latestAudit.changedAt)}` : ''}`
    : (editedMeta ? `${editedMeta.name}${editedMeta.editedAt ? ` · ${formatEventMetaDateTime(editedMeta.editedAt)}` : ''}` : '');
  const lastChangeLabel = latestAudit?.changeSummary || '';
  const noteCount = getPictureDayNoteCount(event);
  const isSchoolHoliday = event.type === 'School Holiday Calendar';
  const plainNoteEditedLabel = getPlainPictureDayNoteEditedLabel(event.noteAttribution);

  const saveNotesOnly = async () => {
    if (!onSavePictureDayNotes || savingNotes) return;
    setSavingNotes(true);
    const saved = await onSavePictureDayNotes(event, { notes: notesDraft });
    setSavingNotes(false);
    if (saved) setEditingNotesOnly(false);
  };

  const addPictureDayNoteFromDrawer = async () => {
    const cleanText = String(newNoteDraft || '').trim();
    if (!onSavePictureDayNotes || savingNotes || !cleanText) return;
    setSavingNotes(true);
    const saved = await onSavePictureDayNotes(event, { newNote: cleanText });
    setSavingNotes(false);
    if (saved) {
      setNewNoteDraft('');
      setAddingNote(false);
    }
  };

  const editPictureDayNoteFromDrawer = async (noteId, text) => {
    const cleanText = String(text || '').trim();
    if (!onSavePictureDayNotes || savingNotes || !cleanText) return false;
    setSavingNotes(true);
    const nextAttribution = editNoteHistory(event.noteAttribution, noteId, authEmail, cleanText);
    const saved = await onSavePictureDayNotes(event, { noteAttribution: nextAttribution });
    setSavingNotes(false);
    return Boolean(saved);
  };

  return (
    <AnimatePresence>
      {event && (
        <motion.aside
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 bg-zinc-950/25 p-1.5 backdrop-blur-sm sm:p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ x: 420 }}
            animate={{ x: 0 }}
            exit={{ x: 420 }}
            transition={{ type: 'spring', damping: 28, stiffness: 260 }}
            onClick={(e) => e.stopPropagation()}
            className="ml-auto flex h-full max-w-xl flex-col overflow-hidden rounded-[1.5rem] bg-cream shadow-2xl sm:rounded-[2rem]"
          >
            <div className="border-b border-zinc-200 px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap gap-2">
                    <Pill className={TYPE_COLORS[event.type] || 'bg-zinc-100 text-zinc-800 border-zinc-200'}>{event.type}</Pill>
                    {getEventIrm(event) ? <Pill className="border-amber-200 bg-amber-50 text-amber-900">IRM {getEventIrm(event)}</Pill> : null}
                    {!event.supabaseId ? <Pill className="border-zinc-200 bg-white text-zinc-500">Historical Event</Pill> : null}
                  </div>
                  <h2 className="mt-2.5 text-[1.65rem] font-semibold leading-tight text-zinc-950 sm:text-[1.8rem]">{event.title}</h2>
                  <p className="mt-1 text-sm text-zinc-500 sm:text-[15px]">{getEventDateLabel(event)} · {getEventTimeLabel(event)}</p>
                  <div className="mt-2 space-y-1 text-[11px] leading-5 text-zinc-500 sm:text-[13px]">
                    <div className="flex flex-wrap gap-x-5 gap-y-0.5">
                      <div><span className="font-semibold text-zinc-700">Created By:</span> {createdByLabel}</div>
                      {editedLabel ? <div><span className="font-semibold text-zinc-700">Last Edited By:</span> {editedLabel}</div> : null}
                    </div>
                    {lastChangeLabel ? (
                      <div><span className="font-semibold text-zinc-700">Last Change:</span> {lastChangeLabel}</div>
                    ) : (event.supabaseId && !eventChangeLogLoading && !eventChangeLogError ? (
                      <div><span className="font-semibold text-zinc-700">Change History:</span> Tracking began {EVENT_CHANGE_TRACKING_START_LABEL}</div>
                    ) : null)}
                  </div>
                </div>
                <button onClick={onClose} className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500 transition hover:border-zinc-300 hover:text-zinc-900">
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="space-y-4 overflow-auto p-4 sm:p-5">
              <div className="flex flex-wrap items-center gap-3">
                {event.supabaseId && canEdit ? (
                  <button
                    type="button"
                    onClick={() => onEditEvent(event)}
                    className="inline-flex items-center gap-2 rounded-2xl bg-[#145C39] px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-[#0F4E31]"
                  >
                    <Pencil size={16} />
                    Edit Event
                  </button>
                ) : null}
                {event.supabaseId && canEdit ? (
                  <button
                    type="button"
                    onClick={() => onDuplicateEvent(event)}
                    className="inline-flex items-center gap-2 rounded-2xl border border-[#AEBB9E] bg-white px-4 py-2.5 text-sm font-bold text-[#145C39] shadow-sm transition hover:-translate-y-0.5 hover:bg-[#F8FAF7]"
                  >
                    <Copy size={16} />
                    Duplicate Event
                  </button>
                ) : null}
                {event.canonicalSchool ? (
                  <>
                    <div className="hidden h-8 w-px bg-zinc-200 sm:block" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => onViewSchool(event.canonicalSchool, event.schoolId)}
                      className="inline-flex min-w-0 items-center gap-2 px-1 text-sm font-bold text-[#145C39] transition hover:text-[#0F4E31]"
                    >
                      <School size={17} className="shrink-0" />
                      <span className="truncate">View School List</span>
                      <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>

              <div className={isSchoolHoliday ? 'grid grid-cols-1 gap-2 sm:gap-2.5' : 'grid grid-cols-2 gap-2 sm:gap-2.5'}>
                <Info icon={CalendarDays} title="Date Range" value={getEventDateLabel(event)} />
                {!isSchoolHoliday ? <Info icon={Clock} title="Arrival / Start" value={getEventTimeLabel(event)} /> : null}
                {!isSchoolHoliday ? <Info icon={UserRoundCheck} title="Photographers" value={displayPhotographerAssignment(event)} /> : null}
                {!isSchoolHoliday ? <Info icon={Users} title="Assistants" value={displayAssistants(event)} /> : null}
              </div>

              <div className="rounded-3xl border border-zinc-200 bg-white/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 text-[11px] font-black uppercase tracking-[0.12em] text-zinc-600"><Pencil size={14} />{isSchoolHoliday ? 'School Holiday Notes' : 'Picture Day Notes'} <span className="font-semibold text-zinc-400">({noteCount})</span></div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!isSchoolHoliday && canEdit && !editingNotesOnly ? <button type="button" onClick={() => setAddingNote(value => !value)} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${addingNote ? 'border-[#AEBB9E] bg-[#DDE8D2]/60 text-zinc-800' : 'border-[#AEBB9E] bg-white text-zinc-700 hover:bg-[#DDE8D2]/40'}`}><Plus size={13} />{addingNote ? 'Close Add Note' : 'Add Picture Day Note'}</button> : null}
                  </div>
                </div>

                {!isSchoolHoliday && canEdit && addingNote && !editingNotesOnly ? (
                  <div className="mt-3 rounded-2xl border border-[#AEBB9E]/70 bg-[#F8FAF7] p-3">
                    <textarea autoFocus value={newNoteDraft} onChange={(event) => setNewNoteDraft(event.target.value)} rows={2} placeholder="Add a new Picture Day note…" className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm leading-5 text-zinc-800 outline-none focus:border-[#AEBB9E]" />
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="text-[10px] font-semibold text-zinc-400">Saved with your name and time.</div>
                      <div className="flex gap-1.5">
                        <button type="button" disabled={savingNotes} onClick={() => { setNewNoteDraft(''); setAddingNote(false); }} className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-zinc-600">Cancel</button>
                        <button type="button" disabled={savingNotes || !String(newNoteDraft || '').trim()} onClick={addPictureDayNoteFromDrawer} className="rounded-xl bg-zinc-900 px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">{savingNotes ? 'Saving…' : 'Add Note'}</button>
                      </div>
                    </div>
                  </div>
                ) : null}

                <PictureDayNoteGroups attribution={event.noteAttribution} notes={event.notes} eventDate={event.date} isSchoolHoliday={isSchoolHoliday} canEdit={canEditNotes && canEdit} onEditNote={editPictureDayNoteFromDrawer} plainNote={
                  editingNotesOnly ? (
                    <div className="mt-4 rounded-2xl border-2 border-[#AEBB9E] bg-[#F8FAF7] p-3 shadow-sm">
                      <div className="space-y-3">
                        <div className="rounded-xl border border-[#AEBB9E]/70 bg-[#DDE8D2]/55 px-3 py-2">
                          <div className="text-[11px] font-black uppercase tracking-[0.14em] text-zinc-700">Editing this Picture Day Note</div>
                          <div className="mt-1 text-[11px] font-semibold text-zinc-500">Original note{plainNoteEditedLabel ? ` · ${plainNoteEditedLabel}` : ''}</div>
                        </div>
                        <div className="rounded-xl border border-zinc-200 bg-white/75 px-3 py-2">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-zinc-400">Original note</div>
                          <LinkifiedText text={event.notes} className="mt-1 text-xs leading-5 text-zinc-600" />
                        </div>
                        <label className="block">
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-zinc-500">Updated note</div>
                          <textarea autoFocus value={notesDraft} onChange={(e) => setNotesDraft(e.target.value)} rows={5} className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm leading-6 text-zinc-800 outline-none focus:border-[#AEBB9E]" />
                        </label>
                        <div className="flex justify-end gap-2">
                          <button type="button" disabled={savingNotes} onClick={() => { setNotesDraft(String(event.notes || '')); setEditingNotesOnly(false); }} className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600">Cancel</button>
                          <button type="button" disabled={savingNotes} onClick={saveNotesOnly} className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{savingNotes ? 'Saving…' : 'Save Changes to This Note'}</button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4">
                      <div className="mb-2 inline-flex rounded-full bg-zinc-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-zinc-500">{isSchoolHoliday ? 'Original Holiday Note' : 'Original Note'}</div>
                      <LinkifiedText text={event.notes} className="text-sm leading-6 text-zinc-800" />
                      <div className="mt-2 flex items-center justify-between gap-3">
                        <div className="min-w-0 text-[11px] font-semibold text-zinc-500">{plainNoteEditedLabel || (isSchoolHoliday ? 'Original School Holiday note' : 'Original Picture Day note')}</div>
                        {canEditNotes && canEdit ? (
                          <button type="button" onClick={() => { setNotesDraft(String(event.notes || '')); setEditingNotesOnly(true); setAddingNote(false); }} className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-600 transition hover:border-[#AEBB9E] hover:bg-[#DDE8D2]/40">Edit This Note</button>
                        ) : null}
                      </div>
                    </div>
                  )
                } />
              </div>

              {event.supabaseId ? <div className="rounded-2xl border border-zinc-200 bg-white/70 p-3"><div className="flex items-center justify-between gap-3"><div><div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 sm:text-xs"><History size={14} />Event Change History</div><div className="mt-0.5 text-[10px] text-zinc-500">Tracking began {EVENT_CHANGE_TRACKING_START_LABEL}</div></div><button type="button" onClick={() => setShowEventChangeHistory(value => !value)} className="shrink-0 rounded-full border border-zinc-200 bg-white px-3 py-1 text-[10px] font-semibold text-zinc-700 transition hover:bg-zinc-50 sm:text-[11px]">{showEventChangeHistory ? 'Hide History' : `View History${eventChangeLog.length ? ` (${eventChangeLog.length})` : ''}`}</button></div>{eventChangeLogError ? <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{eventChangeLogError}</div> : null}{showEventChangeHistory ? <div className="mt-3 space-y-2">{eventChangeLogLoading ? <div className="text-xs text-zinc-500">Loading change history…</div> : null}{!eventChangeLogLoading && !eventChangeLog.length && !eventChangeLogError ? <div className="text-xs text-zinc-500">No event changes have been recorded since tracking began.</div> : null}{eventChangeLog.map(entry => <div key={entry.id} className="rounded-2xl border border-zinc-100 bg-cream/70 p-3"><div className="text-xs font-semibold text-zinc-800">{entry.changedByName || displayNameFromEmail(entry.changedByEmail || '')} <span className="font-normal text-zinc-500">• {formatEventMetaDateTime(entry.changedAt)}</span></div><div className="mt-1 text-xs font-semibold text-zinc-700">{entry.changeSummary}</div>{entry.changes.length > 1 ? <div className="mt-2 space-y-1 border-t border-zinc-100 pt-2">{entry.changes.map((change, index) => <div key={`${entry.id}-${change.field || index}-${index}`} className="text-[11px] leading-4 text-zinc-600">{change.summary || `${change.label}: ${change.before} → ${change.after}`}</div>)}</div> : null}</div>)}<div className="rounded-2xl border border-dashed border-zinc-200 bg-white/60 px-3 py-2 text-[11px] text-zinc-500">Change History tracking began • {EVENT_CHANGE_TRACKING_START_LABEL}. Earlier field-by-field changes were not recorded and are not reconstructed.</div></div> : null}</div> : null}

              {event.supabaseId && canRemove ? <button type="button" onClick={() => { const ok = window.confirm(`Remove event: ${event.title}?\n\nThis will move it to Removed Events so it can be restored later.`); if (ok) onRemoveEvent(event); }} className="inline-flex w-auto items-center rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-left text-xs font-semibold text-rose-700 shadow-sm transition hover:-translate-y-0.5 hover:bg-rose-100">Remove Event</button> : null}
            </div>
          </motion.div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

function Info({ icon: Icon, title, value, large = false }) {
  return (
    <div className="min-w-0 rounded-[1.4rem] border border-zinc-200 bg-white/80 px-3.5 py-3 sm:px-4 sm:py-3.5">
      <div className="flex items-start gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#EEF4E8] text-[#145C39]">
          <Icon size={16} />
        </div>
        <div className="min-w-0">
          <div className="text-[10px] font-black uppercase tracking-[0.12em] text-zinc-500">{title}</div>
          <div className={`mt-1 whitespace-pre-wrap break-words text-zinc-900 ${large ? 'text-[13px] leading-5' : 'text-[13px] font-medium leading-5'}`}>{value}</div>
        </div>
      </div>
    </div>
  );
}


function GlobalSearchResults({ query, schools = SCHOOLS, events, onSelectEvent, onSelectSchool }) {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const normalizedQuery = normalizeSchoolLookupKey(query);
  const allSchoolMatches = (schools || []).filter(school => school.active !== false && !school.mergedInto && [
    school.name, school.notes, school.address, school.city, school.contactFirst, school.contactLast, school.contactEmail, school.contactPhone, school.secondaryContactFirst, school.secondaryContactLast, school.secondaryContactEmail
  ].filter(Boolean).join('\n').toLowerCase().includes(q));
  const schoolMatches = allSchoolMatches.slice(0, 6);

  const matchedSchoolKeys = new Set(allSchoolMatches.map(school => normalizeSchoolLookupKey(school.name)).filter(Boolean));
  const matchesLinkedSchool = (event) => {
    const eventSchoolKey = normalizeSchoolLookupKey(event?.canonicalSchool || '');
    if (!eventSchoolKey) return false;
    if (matchedSchoolKeys.has(eventSchoolKey)) return true;
    for (const schoolKey of matchedSchoolKeys) {
      if (schoolKey && (eventSchoolKey.includes(schoolKey) || schoolKey.includes(eventSchoolKey))) return true;
    }
    return false;
  };

  const today = todayKey();
  const eventMatches = (events || [])
    .filter(event => {
      if (!event || event.active === false) return false;
      const textMatch = [event.title, event.canonicalSchool, event.type, event.notes, event.history, ...getCurrentSchedulePhotographersForWholeEvent(event), ...getCurrentScheduleAssistantsForWholeEvent(event)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
      const titleKey = normalizeSchoolLookupKey(event.title || '');
      const looseTitleMatch = normalizedQuery && titleKey.includes(normalizedQuery);
      return textMatch || looseTitleMatch || matchesLinkedSchool(event);
    })
    .sort((a, b) => {
      const aFuture = String(a.date || '') >= today;
      const bFuture = String(b.date || '') >= today;
      if (aFuture !== bFuture) return aFuture ? -1 : 1;
      if (aFuture && bFuture) return String(a.date || '').localeCompare(String(b.date || ''));
      return String(b.date || '').localeCompare(String(a.date || ''));
    });

  const visibleEventMatches = eventMatches.slice(0, 24);
  if (!schoolMatches.length && !visibleEventMatches.length) return null;
  return (
    <section className="rounded-[2rem] border border-[#AEBB9E] bg-[#DDE8D2]/45 p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950">Global Search Results</h2>
          <p className="mt-1 text-xs text-zinc-600">Searching schools, contacts, notes, photographers, assistants, imported events, and school-linked events.</p>
        </div>
        <Pill className="border-zinc-200 bg-white/80 text-zinc-700">{schoolMatches.length + visibleEventMatches.length} shown</Pill>
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="rounded-3xl border border-zinc-200 bg-white/75 p-3">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Schools</div>
          <div className="space-y-2">
            {schoolMatches.length ? schoolMatches.map(school => (
              <button key={school.name} onClick={() => onSelectSchool(school.name)} className="w-full rounded-2xl border border-zinc-100 bg-cream/70 p-3 text-left transition hover:bg-white hover:shadow-sm">
                <div className="text-sm font-semibold text-zinc-900">{school.name}</div>
                <div className="mt-1 text-xs text-zinc-500">{[school.contactFirst, school.contactLast].filter(Boolean).join('\n') || school.city || 'School List match'}{school.irm ? ` · IRM ${school.irm}` : ''}</div>
              </button>
            )) : <div className="text-xs text-zinc-400">No school matches.</div>}
          </div>
        </div>
        <div className="rounded-3xl border border-zinc-200 bg-white/75 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Events + Assignments</div>
            {eventMatches.length > visibleEventMatches.length ? <div className="text-[11px] text-zinc-400">Showing first {visibleEventMatches.length} of {eventMatches.length}</div> : null}
          </div>
          <div className="max-h-[34rem] space-y-2 overflow-auto pr-1">
            {visibleEventMatches.length ? visibleEventMatches.map(event => (
              <button key={event.id} onClick={() => onSelectEvent(event)} className="w-full rounded-2xl border border-zinc-100 bg-cream/70 p-3 text-left transition hover:bg-white hover:shadow-sm">
                <div className="text-sm font-semibold text-zinc-900">{event.title}</div>
                <div className="mt-1 text-xs text-zinc-500">{shortDate(event.date)} · {event.type} · {displayPhotographerAssignment(event)}</div>
              </button>
            )) : <div className="text-xs text-zinc-400">No event matches.</div>}
          </div>
        </div>
      </div>
    </section>
  );
}


function csvEscape(value) {
  const text = value === null || value === undefined ? '' : Array.isArray(value) || typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadTextFile(filename, content, type = 'text/plain;charset=utf-8') {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function toCsv(rows = []) {
  const allKeys = Array.from(new Set(rows.flatMap(row => Object.keys(row || {}))));
  if (!allKeys.length) return '';
  return [allKeys.map(csvEscape).join(','), ...rows.map(row => allKeys.map(key => csvEscape(row?.[key])).join(','))].join('\n');
}

function stripHtmlForIcs(value = '') {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeIcsText(value = '') {
  return stripHtmlForIcs(value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function foldIcsLine(line = '') {
  const text = String(line || '');
  const parts = [];
  let remaining = text;
  while (remaining.length > 73) {
    parts.push(remaining.slice(0, 73));
    remaining = ' ' + remaining.slice(73);
  }
  parts.push(remaining);
  return parts.join('\r\n');
}

function icsDate(value) {
  return String(value || '').replace(/-/g, '').slice(0, 8);
}

function makeIcsUid(event = {}) {
  const raw = String(event.sourceEventId || event.supabaseId || event.id || `${event.title}-${event.date}` || `event-${Date.now()}`);
  return `${raw.replace(/[^a-zA-Z0-9._-]/g, '-') }@ismile-scheduler`;
}

function eventToIcsBlock(event = {}, index = 0) {
  const startDate = icsDate(event.date || todayKey());
  const endDate = icsDate(addDays(event.endDate || event.date || todayKey(), 1));
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${startDate}`,
    `DTEND;VALUE=DATE:${endDate}`,
    `DTSTAMP:${stamp}`,
    `UID:${escapeIcsText(makeIcsUid(event) || `ismile-${index}@ismile-scheduler`)}`,
    `CREATED:${stamp}`,
    event.notes ? `DESCRIPTION:${escapeIcsText(event.notes)}` : '',
    event.updatedAt ? `LAST-MODIFIED:${new Date(event.updatedAt).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}` : `LAST-MODIFIED:${stamp}`,
    event.canonicalSchool || event.address ? `LOCATION:${escapeIcsText(event.address || event.canonicalSchool || '')}` : '',
    'SEQUENCE:0',
    'STATUS:CONFIRMED',
    `SUMMARY:${escapeIcsText(event.title || 'Untitled Event')}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT'
  ].filter(Boolean);
  return lines.map(foldIcsLine).join('\r\n');
}

function eventsToIcs(events = [], calendarName = 'iSmile Scheduler Events') {
  const blocks = (events || [])
    .filter(event => event && event.active !== false && event.date && event.title)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.title || '').localeCompare(String(b.title || '')))
    .map(eventToIcsBlock);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//iSmile Studios//iSmile Scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    ...blocks,
    'END:VCALENDAR'
  ].map(foldIcsLine).join('\r\n');
}

function crc32Bytes(bytes = new Uint8Array()) {
  let crc = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ -1) >>> 0;
}

function stringToBytes(text = '') {
  return new TextEncoder().encode(text);
}

function writeUint16(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
}

function writeUint32(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
  bytes[offset + 2] = (value >>> 16) & 255;
  bytes[offset + 3] = (value >>> 24) & 255;
}

function downloadZipFile(filename, files = []) {
  if (typeof window === 'undefined') return;
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  files.forEach(file => {
    const nameBytes = stringToBytes(file.name);
    const dataBytes = stringToBytes(file.content || '');
    const crc = crc32Bytes(dataBytes);
    const local = new Uint8Array(30 + nameBytes.length);
    writeUint32(local, 0, 0x04034b50);
    writeUint16(local, 4, 20);
    writeUint16(local, 6, 0x0800);
    writeUint16(local, 8, 0);
    writeUint16(local, 10, 0);
    writeUint16(local, 12, 0);
    writeUint32(local, 14, crc);
    writeUint32(local, 18, dataBytes.length);
    writeUint32(local, 22, dataBytes.length);
    writeUint16(local, 26, nameBytes.length);
    writeUint16(local, 28, 0);
    local.set(nameBytes, 30);
    localParts.push(local, dataBytes);

    const central = new Uint8Array(46 + nameBytes.length);
    writeUint32(central, 0, 0x02014b50);
    writeUint16(central, 4, 20);
    writeUint16(central, 6, 20);
    writeUint16(central, 8, 0x0800);
    writeUint16(central, 10, 0);
    writeUint16(central, 12, 0);
    writeUint16(central, 14, 0);
    writeUint32(central, 16, crc);
    writeUint32(central, 20, dataBytes.length);
    writeUint32(central, 24, dataBytes.length);
    writeUint16(central, 28, nameBytes.length);
    writeUint16(central, 30, 0);
    writeUint16(central, 32, 0);
    writeUint16(central, 34, 0);
    writeUint16(central, 36, 0);
    writeUint32(central, 38, 0);
    writeUint32(central, 42, offset);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  });
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  writeUint32(end, 0, 0x06054b50);
  writeUint16(end, 4, 0);
  writeUint16(end, 6, 0);
  writeUint16(end, 8, files.length);
  writeUint16(end, 10, files.length);
  writeUint32(end, 12, centralSize);
  writeUint32(end, 16, offset);
  writeUint16(end, 20, 0);
  const blob = new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}


function makeBackupFilename(label, extension) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `ismile-scheduler-${label}-${stamp}.${extension}`;
}

function RolloutController({ rolloutCapacityOverrides = {}, setRolloutCapacityOverrides, authEmail = '' }) {
  const currentYear = Number(todayKey().slice(0, 4));
  const currentWeekStart = getSundayStart(todayKey());
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const weekOptions = useMemo(() => getRolloutWeekOptionsForYear(selectedYear), [selectedYear]);
  const [selectedWeekStart, setSelectedWeekStart] = useState(currentWeekStart);
  const effectiveCapacity = getWeeklyRolloutCapacity(selectedWeekStart, rolloutCapacityOverrides);
  const [capacityValue, setCapacityValue] = useState(String(effectiveCapacity));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const overrideEntries = useMemo(() => Object.entries(rolloutCapacityOverrides || {})
    .filter(([, capacity]) => Number.isInteger(Number(capacity)))
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [rolloutCapacityOverrides]);

  useEffect(() => {
    const options = getRolloutWeekOptionsForYear(selectedYear);
    if (!options.some(option => option.start === selectedWeekStart)) {
      const preferred = options.find(option => todayKey() >= option.start && todayKey() <= option.end) || options[0];
      if (preferred) setSelectedWeekStart(preferred.start);
    }
  }, [selectedYear, selectedWeekStart]);

  useEffect(() => {
    setCapacityValue(String(getWeeklyRolloutCapacity(selectedWeekStart, rolloutCapacityOverrides)));
  }, [selectedWeekStart, rolloutCapacityOverrides]);

  const saveCapacity = async () => {
    const capacity = Number(capacityValue);
    if (!Number.isInteger(capacity) || capacity < MIN_WEEKLY_ROLLOUT_CAPACITY || capacity > MAX_WEEKLY_ROLLOUT_CAPACITY) {
      setMessage(`Enter a whole-number capacity from ${MIN_WEEKLY_ROLLOUT_CAPACITY} to ${MAX_WEEKLY_ROLLOUT_CAPACITY}.`);
      return;
    }
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected, so this weekly setting could not be saved.');
      return;
    }

    setSaving(true);
    setMessage('Saving rollout capacity…');
    let error = null;
    if (capacity === DEFAULT_WEEKLY_ROLLOUT_CAPACITY) {
      ({ error } = await supabase
        .from('rollout_capacity_overrides')
        .delete()
        .in('week_start', [selectedWeekStart, addDays(selectedWeekStart, 1)]));
    } else {
      ({ error } = await supabase.from('rollout_capacity_overrides').upsert({
        week_start: selectedWeekStart,
        capacity,
        updated_by: authEmail || null,
        updated_at: new Date().toISOString()
      }, { onConflict: 'week_start' }));
    }
    setSaving(false);

    if (error) {
      setMessage(`Could not save rollout capacity: ${error.message}. Run the included v1.89 rollout-controller SQL if it has not been installed yet.`);
      return;
    }

    setRolloutCapacityOverrides?.(prev => {
      const next = { ...(prev || {}) };
      if (capacity === DEFAULT_WEEKLY_ROLLOUT_CAPACITY) delete next[selectedWeekStart];
      else next[selectedWeekStart] = capacity;
      return next;
    });
    setMessage(capacity === DEFAULT_WEEKLY_ROLLOUT_CAPACITY
      ? `Week of ${shortDate(selectedWeekStart)} reset to the default capacity of ${DEFAULT_WEEKLY_ROLLOUT_CAPACITY}.`
      : `Week of ${shortDate(selectedWeekStart)} saved at ${capacity} rollouts.`);
  };

  const resetCapacity = async () => {
    setCapacityValue(String(DEFAULT_WEEKLY_ROLLOUT_CAPACITY));
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setMessage('Supabase is not connected, so this weekly setting could not be reset.');
      return;
    }
    setSaving(true);
    setMessage('Resetting to default…');
    const { error } = await supabase
      .from('rollout_capacity_overrides')
      .delete()
      .in('week_start', [selectedWeekStart, addDays(selectedWeekStart, 1)]);
    setSaving(false);
    if (error) {
      setMessage(`Could not reset rollout capacity: ${error.message}.`);
      return;
    }
    setRolloutCapacityOverrides?.(prev => {
      const next = { ...(prev || {}) };
      delete next[selectedWeekStart];
      return next;
    });
    setMessage(`Week of ${shortDate(selectedWeekStart)} reset to the default capacity of ${DEFAULT_WEEKLY_ROLLOUT_CAPACITY}.`);
  };

  return (
    <div className="rounded-[2rem] border border-[#AEBB9E] bg-[#DDE8D2]/35 p-5 shadow-sm">
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div>
          <h3 className="font-semibold text-zinc-950">Rollout Controller</h3>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-zinc-600">Weekly rollout capacity uses a Sunday–Saturday week. Normal weeks default to {DEFAULT_WEEKLY_ROLLOUT_CAPACITY}; only exception weeks are saved.</p>
        </div>
        <Pill className="border-[#AEBB9E] bg-white/80 text-zinc-800">Default: {DEFAULT_WEEKLY_ROLLOUT_CAPACITY}</Pill>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-[140px_minmax(240px,1fr)_160px_auto] md:items-end">
        <label>
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Year</div>
          <select value={selectedYear} onChange={(event) => setSelectedYear(Number(event.target.value))} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-semibold text-zinc-900 outline-none focus:border-[#AEBB9E]">
            {[currentYear - 1, currentYear, currentYear + 1, currentYear + 2].map(year => <option key={year} value={year}>{year}</option>)}
          </select>
        </label>
        <label>
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Week (Sunday–Saturday)</div>
          <select value={selectedWeekStart} onChange={(event) => setSelectedWeekStart(event.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-semibold text-zinc-900 outline-none focus:border-[#AEBB9E]">
            {weekOptions.map(option => <option key={option.start} value={option.start}>{option.label}</option>)}
          </select>
        </label>
        <label>
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Capacity</div>
          <input type="number" min={MIN_WEEKLY_ROLLOUT_CAPACITY} max={MAX_WEEKLY_ROLLOUT_CAPACITY} step="1" value={capacityValue} onChange={(event) => setCapacityValue(event.target.value)} className="mt-1 w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-black text-zinc-900 outline-none focus:border-[#AEBB9E]" />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={saving} onClick={saveCapacity} className="rounded-2xl bg-zinc-900 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" disabled={saving || effectiveCapacity === DEFAULT_WEEKLY_ROLLOUT_CAPACITY} onClick={resetCapacity} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-bold text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40">Reset to {DEFAULT_WEEKLY_ROLLOUT_CAPACITY}</button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-600">
        <span>Selected week: {shortDate(selectedWeekStart)} – {shortDate(addDays(selectedWeekStart, 6))}</span>
        <span>•</span>
        <span>Effective capacity: {effectiveCapacity}</span>
        {rolloutCapacityOverrides?.[selectedWeekStart] ? <Pill className="border-amber-200 bg-amber-50 text-amber-800">Override</Pill> : <Pill className="border-emerald-200 bg-emerald-50 text-emerald-800">Default</Pill>}
      </div>
      {message ? <div className="mt-3 rounded-2xl border border-zinc-200 bg-white/80 px-3 py-2 text-sm text-zinc-700">{message}</div> : null}
      {overrideEntries.length ? (
        <div className="mt-4 border-t border-[#AEBB9E]/50 pt-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Saved Exceptions</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {overrideEntries.map(([weekStart, capacity]) => (
              <button key={weekStart} type="button" onClick={() => { setSelectedYear(Number(weekStart.slice(0, 4))); setSelectedWeekStart(weekStart); }} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold text-zinc-700 shadow-sm hover:border-[#AEBB9E]">
                {shortDate(weekStart)}: {capacity}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AdminDisclosure({ label, summary = '', defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white/65 p-2 shadow-sm">
      <button type="button" onClick={() => setOpen(value => !value)} className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-white/80" aria-expanded={open}>
        <div className="min-w-0">
          <div className="text-sm font-black text-zinc-900">{label}</div>
          {summary ? <div className="mt-0.5 text-xs font-medium text-zinc-500">{summary}</div> : null}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-zinc-500">
          {open ? 'Collapse' : 'Expand'}
          <ChevronRight size={15} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        </span>
      </button>
      {open ? <div className="mt-2">{children}</div> : null}
    </section>
  );
}

function AdminPage({ events, schools, photographers, assistants, staffMembers = [], eventsMessage, schoolsMessage, reloadEvents, reloadSchools, reloadTeamMembers, authEmail, rolloutCapacityOverrides = {}, setRolloutCapacityOverrides }) {
  const activeEvents = (events || []).filter(event => event.active !== false);
  const removedEvents = (events || []).filter(event => event.active === false);
  const googleImported = activeEvents.filter(event => event.source === 'google_calendar_import');
  const manualEvents = activeEvents.filter(event => event.source !== 'google_calendar_import');
  const fall2026 = activeEvents.filter(event => event.date >= '2026-09-01' && event.date <= '2026-11-30');
  const schoolLinked = activeEvents.filter(event => event.schoolId);
  const unlinked = activeEvents.filter(event => !event.schoolId && event.supabaseId);
  const activeSchools = (schools || []).filter(school => school.active !== false);
  const inactiveSchools = (schools || []).filter(school => school.active === false || school.mergedInto);
  const [adminUsers, setAdminUsers] = useState([]);
  const [adminUsersMessage, setAdminUsersMessage] = useState('Loading users and permissions...');
  const [adminUsersSaving, setAdminUsersSaving] = useState(false);
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffMessage, setStaffMessage] = useState('');
  const [newStaff, setNewStaff] = useState({ name: '', email: '', phone: '', roles: ['photographer'] });
  const [unlinkedSearch, setUnlinkedSearch] = useState('');
  const [manualSchoolSelections, setManualSchoolSelections] = useState({});
  const [linkingEventId, setLinkingEventId] = useState('');
  const [unlinkedMessage, setUnlinkedMessage] = useState('');
  const [skippedUnlinkedEventIds, setSkippedUnlinkedEventIds] = useState(() => {
    if (typeof window === 'undefined') return [];
    try { return JSON.parse(window.localStorage.getItem('schedulerSkippedUnlinkedEventIds') || '[]'); } catch { return []; }
  });
  const [irmSearch, setIrmSearch] = useState('');
  const [irmDrafts, setIrmDrafts] = useState({});
  const [irmSavingId, setIrmSavingId] = useState('');
  const [irmMessage, setIrmMessage] = useState('');

  useEffect(() => {
    setIrmDrafts(current => {
      const next = { ...current };
      (schools || []).forEach(school => {
        if (!school?.id) return;
        if (!(school.id in next)) next[school.id] = school.irm === null || school.irm === undefined ? '' : String(school.irm);
      });
      return next;
    });
  }, [schools]);

  const skipUnlinkedEvent = (event) => {
    const id = event?.supabaseId || event?.id;
    if (!id) return;
    setSkippedUnlinkedEventIds(prev => {
      const next = Array.from(new Set([...(prev || []), id]));
      if (typeof window !== 'undefined') window.localStorage.setItem('schedulerSkippedUnlinkedEventIds', JSON.stringify(next));
      return next;
    });
    setUnlinkedMessage(`Skipped ${event.title}. It will stay unlinked and hidden from this repair list on this browser.`);
  };

  const restoreSkippedUnlinkedEvents = () => {
    setSkippedUnlinkedEventIds([]);
    if (typeof window !== 'undefined') window.localStorage.removeItem('schedulerSkippedUnlinkedEventIds');
    setUnlinkedMessage('Skipped unlinked events are showing again.');
  };

  const activeStaffMembers = useMemo(() => groupStaffMembers(staffMembers?.length ? staffMembers : builtInStaffMembers()), [staffMembers]);

  const activeVisibleSchools = useMemo(() => (schools || []).filter(school => school && school.active !== false && !school.mergedInto), [schools]);

  const irmSchools = useMemo(() => {
    const search = irmSearch.trim().toLowerCase();
    return (schools || [])
      .filter(school => school?.id && (!search || [school.name, school.district, school.city, school.irm].filter(value => value !== null && value !== undefined).join(' ').toLowerCase().includes(search)))
      .slice()
      .sort((a, b) => {
        const aInactive = a.active === false || Boolean(a.mergedInto);
        const bInactive = b.active === false || Boolean(b.mergedInto);
        if (aInactive !== bInactive) return aInactive ? 1 : -1;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
  }, [schools, irmSearch]);

  const saveSchoolIrm = async (school) => {
    if (!school?.id) {
      setIrmMessage('This school does not have a canonical Supabase row id, so its IRM was not changed.');
      return;
    }
    const raw = String(irmDrafts[school.id] ?? '').trim();
    const nextIrm = raw === '' ? null : Number(raw);
    if (raw !== '' && (!Number.isFinite(nextIrm) || nextIrm < 0)) {
      setIrmMessage(`Enter a valid IRM number for ${school.name}.`);
      return;
    }
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setIrmMessage('Supabase is not connected, so the IRM was not saved.');
      return;
    }

    setIrmSavingId(school.id);
    setIrmMessage(`Saving IRM for ${school.name}…`);
    const { data, error } = await supabase
      .from('schools')
      .update({ irm: nextIrm, updated_at: new Date().toISOString() })
      .eq('id', school.id)
      .select('id, name, irm')
      .single();
    setIrmSavingId('');

    if (error || !data?.id) {
      setIrmMessage(`Could not update ${school.name}: ${error?.message || 'Supabase did not confirm the canonical school row.'}`);
      return;
    }

    setIrmDrafts(current => ({ ...current, [school.id]: data.irm === null || data.irm === undefined ? '' : String(data.irm) }));
    await reloadSchools?.();
    setIrmMessage(`${school.name} IRM saved as ${data.irm ?? 'blank'}. Only the IRM field was updated.`);
  };

  const unlinkedEventCandidates = useMemo(() => {
    const search = unlinkedSearch.trim().toLowerCase();
    const seen = new Set();
    return (unlinked || [])
      .filter(event => event && event.supabaseId && event.active !== false)
      .filter(event => !skippedUnlinkedEventIds.includes(event.supabaseId || event.id))
      .filter(event => {
        if (!search) return true;
        const text = [event.title, event.canonicalSchool, event.type, event.date].filter(Boolean).join(' ').toLowerCase();
        return text.includes(search);
      })
      .map(event => {
        const suggestion = resolveSchoolListMatch(event.canonicalSchool || event.title || '', activeVisibleSchools) || resolveSchoolListMatch(event.title || '', activeVisibleSchools);
        return { event, suggestion };
      })
      .filter(({ event }) => {
        const key = `${event.date || ''}|${event.title || ''}|${event.canonicalSchool || ''}`.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => String(b.event.date || '').localeCompare(String(a.event.date || '')) || String(a.event.title || '').localeCompare(String(b.event.title || '')))
      .slice(0, 75);
  }, [unlinked, activeVisibleSchools, unlinkedSearch, skippedUnlinkedEventIds]);

  const linkUnlinkedEventToSchool = async (event, schoolId) => {
    const selectedSchool = activeVisibleSchools.find(school => school.id === schoolId);
    if (!event?.supabaseId || !selectedSchool?.id) {
      setUnlinkedMessage('Choose a school before linking this event.');
      return;
    }
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setUnlinkedMessage('Supabase is not connected yet, so this event could not be linked.');
      return;
    }
    const ok = window.confirm(`Link this event to ${selectedSchool.name}?\n\n${event.title}\n${formatDate(event.date)}\n\nThis only updates this event record. It does not rename or delete anything.`);
    if (!ok) return;
    setLinkingEventId(event.supabaseId);
    setUnlinkedMessage('Linking event...');
    const { data: linkedRow, error } = await supabase
      .from('events')
      .update({
        school_id: selectedSchool.id,
        canonical_school: selectedSchool.name,
        updated_at: new Date().toISOString()
      })
      .eq('id', event.supabaseId)
      .select()
      .single();
    setLinkingEventId('');
    if (error) {
      setUnlinkedMessage(`Could not link event: ${error.message}`);
      return;
    }
    const linkedEvent = supabaseRowToEvent(linkedRow);
    const auditResult = await recordEventChangeLog(supabase, event.supabaseId, event, linkedEvent, authEmail);
    setManualSchoolSelections(prev => {
      const next = { ...prev };
      delete next[event.supabaseId];
      return next;
    });
    await reloadEvents?.();
    setUnlinkedMessage(`Linked ${event.title} to ${selectedSchool.name}.${auditResult.error ? ` Change History could not be recorded: ${auditResult.error.message}.` : ''}`);
  };

  const saveStaffMember = async (event) => {
    event?.preventDefault?.();
    const name = normalizeMemberName(newStaff.name || '');
    if (!name) {
      setStaffMessage('Enter a staff member name.');
      return;
    }
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStaffMessage('Supabase is not connected yet.');
      return;
    }
    setStaffSaving(true);
    const selectedRoles = newStaff.roles?.length ? newStaff.roles : ['photographer'];
    const rows = selectedRoles.map(role => ({
      name,
      title: null,
      email: newStaff.email.trim().toLowerCase() || null,
      phone: newStaff.phone.trim() || null,
      role,
      active: true,
      updated_at: new Date().toISOString()
    }));
    const { error } = await supabase
      .from('staff_members')
      .upsert(rows, { onConflict: 'name,role' });
    setStaffSaving(false);
    if (error) {
      setStaffMessage(`Could not save staff contact: ${error.message}. If this mentions the title column, run supabase/staff_directory_migration.sql once.`);
      return;
    }
    setNewStaff({ name: '', email: '', phone: '', roles: ['photographer'] });
    await reloadTeamMembers?.();
    setStaffMessage(`${name} was saved to the staff directory.`);
  };

  const updateStaffMember = async (member, patch) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStaffMessage('Supabase is not connected yet.');
      return;
    }
    if (!member?.id || String(member.id).startsWith('builtin-')) {
      setStaffMessage('This built-in staff member needs to be saved to Supabase before editing contact details.');
      return;
    }
    setStaffSaving(true);
    const { error } = await supabase
      .from('staff_members')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', member.id);
    setStaffSaving(false);
    if (error) {
      setStaffMessage(`Could not update staff contact: ${error.message}. If this mentions the title column, run supabase/staff_directory_migration.sql once.`);
      return;
    }
    await reloadTeamMembers?.();
    setStaffMessage(`${member.name || 'Staff member'} was updated.`);
  };


  const updateStaffGroup = async (member, patch) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStaffMessage('Supabase is not connected yet.');
      return;
    }
    const editableRows = (member.originalRows || []).filter(row => row?.id && !String(row.id).startsWith('builtin-'));
    if (!editableRows.length) {
      setStaffMessage('This built-in staff member needs to be saved to Supabase before editing contact details.');
      return;
    }
    setStaffSaving(true);
    const updates = await Promise.all(editableRows.map(row => supabase
      .from('staff_members')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', row.id)));
    setStaffSaving(false);
    const failed = updates.find(result => result.error);
    if (failed?.error) {
      setStaffMessage(`Could not update staff contact: ${failed.error.message}.`);
      return;
    }
    await reloadTeamMembers?.();
    setStaffMessage(`${member.name || 'Staff member'} was updated.`);
  };

  const setStaffRoleActive = async (member, role, active) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStaffMessage('Supabase is not connected yet.');
      return;
    }
    const existingRow = member.roleRows?.[role];
    if (existingRow?.id && !String(existingRow.id).startsWith('builtin-')) {
      setStaffSaving(true);
      const { error } = await supabase
        .from('staff_members')
        .update({ active, updated_at: new Date().toISOString() })
        .eq('id', existingRow.id);
      setStaffSaving(false);
      if (error) {
        setStaffMessage(`Could not update role: ${error.message}`);
        return;
      }
    } else if (active) {
      setStaffSaving(true);
      const { error } = await supabase
        .from('staff_members')
        .upsert({
          name: member.name,
          title: member.title || null,
          email: member.email || null,
          phone: member.phone || null,
          role,
          active: true,
          updated_at: new Date().toISOString()
        }, { onConflict: 'name,role' });
      setStaffSaving(false);
      if (error) {
        setStaffMessage(`Could not add role: ${error.message}`);
        return;
      }
    }
    await reloadTeamMembers?.();
    setStaffMessage(`${member.name || 'Staff member'} roles updated.`);
  };

  const setStaffGroupActive = async (member, active) => {
    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setStaffMessage('Supabase is not connected yet.');
      return;
    }
    const editableRows = (member.originalRows || []).filter(row => row?.id && !String(row.id).startsWith('builtin-'));
    if (!editableRows.length) {
      setStaffMessage('This built-in staff member needs to be saved to Supabase before changing active status.');
      return;
    }
    setStaffSaving(true);
    const updates = await Promise.all(editableRows.map(row => supabase
      .from('staff_members')
      .update({ active, updated_at: new Date().toISOString() })
      .eq('id', row.id)));
    setStaffSaving(false);
    const failed = updates.find(result => result.error);
    if (failed?.error) {
      setStaffMessage(`Could not update staff status: ${failed.error.message}.`);
      return;
    }
    await reloadTeamMembers?.();
    setStaffMessage(`${member.name || 'Staff member'} was marked ${active ? 'active' : 'inactive'}.`);
  };

  const loadAdminUsers = async () => {
    if (!hasSupabaseEnv()) {
      setAdminUsersMessage('Supabase is not connected yet. Users and permissions require Supabase.');
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      setAdminUsersMessage('Supabase client was not available.');
      return;
    }
    const { data, error } = await supabase
      .from('app_users')
      .select('id, name, email, role, active, approval_status, auth_user_id, last_active_at, created_at, updated_at')
      .order('active', { ascending: false })
      .order('name', { ascending: true });
    if (error) {
      setAdminUsersMessage(`Users table is not ready yet: ${error.message}. Run the reviewed v2.20 approval migration, then reload.`);
      return;
    }
    setAdminUsers(data || []);
    setAdminUsersMessage(`${data?.length || 0} user${data?.length === 1 ? '' : 's'} loaded.`);
  };

  useEffect(() => {
    loadAdminUsers();
  }, []);

  const updateAdminUser = async (id, patch) => {
    const supabase = createClient();
    if (!supabase) return;
    setAdminUsersSaving(true);
    try {
      const { error } = await supabase.rpc('scheduler_admin_update_user', {
        p_id: id, p_role: patch.role || null, p_action: patch.action || null
      });
      if (error) throw error;
      await loadAdminUsers();
    } catch (error) {
      setAdminUsersMessage(`Could not update user: ${error.message}`);
    } finally {
      setAdminUsersSaving(false);
    }
  };

  const exportPackage = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: 'iSmile Scheduler',
      counts: {
        activeEvents: activeEvents.length,
        removedEvents: removedEvents.length,
        schools: schools?.length || 0,
        activeSchools: activeSchools.length,
        inactiveOrMergedSchools: inactiveSchools.length
      },
      events: events || [],
      schools: schools || [],
      teamMembers: { photographers, assistants }
    };
    downloadTextFile(makeBackupFilename('full-backup', 'json'), JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  };

  const exportEventsCsv = () => {
    const rows = (events || []).map(event => ({
      id: event.id,
      supabaseId: event.supabaseId,
      date: event.date,
      endDate: event.endDate || '',
      title: event.title,
      school: event.canonicalSchool || '',
      type: event.type,
      status: event.status,
      arrivalTime: event.arrivalTime || '',
      startTime: event.time || '',
      photographers: (event.photographers || []).join('; '),
      assistants: (event.assistants || []).join('; '),
      source: event.source || '',
      active: event.active !== false,
      notes: event.notes || '',
      noteAttribution: event.noteAttribution ? JSON.stringify(event.noteAttribution) : ''
    }));
    downloadTextFile(makeBackupFilename('events', 'csv'), toCsv(rows), 'text/csv;charset=utf-8');
  };

  const exportSchoolsCsv = () => {
    const rows = (schools || []).map(school => ({
      id: school.id,
      name: school.name,
      originalName: school.originalName || '',
      district: school.district || '',
      irm: school.irm || '',
      address: school.address || '',
      city: school.city || '',
      stateZip: school.stateZip || '',
      contactFirst: school.contactFirst || '',
      contactLast: school.contactLast || '',
      contactPhone: school.contactPhone || '',
      contactEmail: school.contactEmail || '',
      mergedInto: school.mergedInto || '',
      active: school.active !== false,
      notes: school.notes || '',
      noteAttribution: school.noteAttribution ? JSON.stringify(school.noteAttribution) : ''
    }));
    downloadTextFile(makeBackupFilename('schools', 'csv'), toCsv(rows), 'text/csv;charset=utf-8');
  };

  const exportIcsPackage = () => {
    const activeExportEvents = activeEvents.filter(event => event?.date && event?.title);
    const groups = [
      ['all_events.ics', activeExportEvents, 'iSmile Scheduler — All Events'],
      ['fall_picture_days.ics', activeExportEvents.filter(event => String(event.type || '').toLowerCase().includes('fall')), 'iSmile Scheduler — Fall Picture Days'],
      ['spring_picture_days.ics', activeExportEvents.filter(event => String(event.type || '').toLowerCase().includes('spring')), 'iSmile Scheduler — Spring Picture Days'],
      ['makeups.ics', activeExportEvents.filter(event => String(event.type || '').toLowerCase().includes('makeup')), 'iSmile Scheduler — Makeups'],
      ['sports.ics', activeExportEvents.filter(event => String(event.type || '').toLowerCase().includes('sport')), 'iSmile Scheduler — Sports'],
      ['special_events.ics', activeExportEvents.filter(event => String(event.type || '').toLowerCase().includes('special')), 'iSmile Scheduler — Special Events']
    ];
    const readme = [
      'iSmile Scheduler ICS Backup Package',
      `Exported: ${new Date().toISOString()}`,
      '',
      'Import these .ics files into Google Calendar if you ever need to rebuild calendar events from Scheduler.',
      'Picture Day Info from Scheduler is exported as the Google Calendar event description.',
      'Events are exported as all-day events to match the original school-calendar import style.',
      '',
      `Active events exported: ${activeExportEvents.length}`
    ].join('\n');
    downloadZipFile(makeBackupFilename('ics-package', 'zip'), [
      { name: 'README.txt', content: readme },
      ...groups.map(([name, groupEvents, calendarName]) => ({ name, content: eventsToIcs(groupEvents, calendarName) }))
    ]);
  };

  const copyBackupSql = async () => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '_');
    const sql = `create table if not exists events_backup_${stamp} as select * from public.events;\ncreate table if not exists schools_backup_${stamp} as select * from public.schools;`;
    try {
      await navigator.clipboard.writeText(sql);
      alert('Backup SQL copied. Paste it into Supabase SQL Editor before a risky update.');
    } catch {
      downloadTextFile(makeBackupFilename('backup-sql', 'sql'), sql, 'text/sql;charset=utf-8');
    }
  };

  const cards = [
    ['Active Events', activeEvents.length],
    ['Removed Events', removedEvents.length],
    ['Imported ICS Events', googleImported.length],
    ['Manual/App Events', manualEvents.length],
    ['Fall 2026 Events', fall2026.length],
    ['School-Linked Events', `${schoolLinked.length}/${activeEvents.length}`],
    ['Unlinked Events', unlinked.length],
    ['Active Schools', activeSchools.length],
    ['Merged/Hidden Schools', inactiveSchools.length]
  ];

  return (
    <div className="space-y-5">
      <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-5 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-zinc-950">Admin</h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-zinc-600">Simple safety tools for backups, exports, and quick scheduler health checks. These buttons do not delete or change data.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={reloadEvents} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-900 shadow-sm hover:bg-zinc-50">Reload Events</button>
            <button type="button" onClick={reloadSchools} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-900 shadow-sm hover:bg-zinc-50">Reload Schools</button>
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        <button type="button" onClick={exportPackage} className="rounded-3xl border border-[#AEBB9E] bg-[#DDE8D2]/70 p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:bg-[#DDE8D2]">
          <div className="text-sm font-bold text-zinc-950">Download Full Backup</div>
          <div className="mt-2 text-sm leading-6 text-zinc-600">JSON package with events, schools, team members, removed events, and counts.</div>
        </button>
        <button type="button" onClick={exportIcsPackage} className="rounded-3xl border border-sky-200 bg-sky-50/80 p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:bg-sky-100">
          <div className="text-sm font-bold text-zinc-950">Download ICS Package</div>
          <div className="mt-2 text-sm leading-6 text-zinc-600">Google Calendar-friendly .ics backup package. Picture Day Info becomes the calendar description.</div>
        </button>
        <button type="button" onClick={exportEventsCsv} className="rounded-3xl border border-zinc-200 bg-white/70 p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:bg-white">
          <div className="text-sm font-bold text-zinc-950">Download Events CSV</div>
          <div className="mt-2 text-sm leading-6 text-zinc-600">Spreadsheet-friendly export of active and removed event records.</div>
        </button>
        <button type="button" onClick={exportSchoolsCsv} className="rounded-3xl border border-zinc-200 bg-white/70 p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:bg-white">
          <div className="text-sm font-bold text-zinc-950">Download Schools CSV</div>
          <div className="mt-2 text-sm leading-6 text-zinc-600">Spreadsheet-friendly export of school records, contacts, IRM, and merge status.</div>
        </button>
      </div>

      <div className="rounded-[2rem] border border-amber-200 bg-amber-50/70 p-5 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="font-semibold text-amber-950">Before risky SQL updates</h3>
            <p className="mt-1 text-sm leading-6 text-amber-900">Copy a quick Supabase backup-table command for events and schools. This is useful on the free Supabase plan where automatic backups are limited.</p>
          </div>
          <button type="button" onClick={copyBackupSql} className="rounded-2xl bg-amber-900 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-amber-950">Copy Backup SQL</button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-3xl border border-zinc-200 bg-white/70 p-4 shadow-sm">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</div>
            <div className="mt-2 text-2xl font-black text-zinc-950">{value}</div>
          </div>
        ))}
      </div>

      <AdminDisclosure label="Rollout Controller" summary="Weekly rollout capacity and saved exception weeks.">
        <RolloutController rolloutCapacityOverrides={rolloutCapacityOverrides} setRolloutCapacityOverrides={setRolloutCapacityOverrides} authEmail={authEmail} />
      </AdminDisclosure>

      <AdminDisclosure label="School IRM Manager" summary="Update only the IRM field on exact canonical School List rows.">
        <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-4 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <h3 className="font-semibold text-zinc-950">School IRM Manager</h3>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-zinc-600">Quick Admin editor for IRM values across the School List. Each Save updates only that school's <strong>IRM</strong> field by its exact canonical Supabase row ID—names, contacts, notes, merge state, and other school data are not touched.</p>
            </div>
            <input value={irmSearch} onChange={event => setIrmSearch(event.target.value)} placeholder="Search schools…" className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E] md:w-72" />
          </div>
          {irmMessage ? <div className="mt-3 rounded-2xl border border-zinc-200 bg-cream/70 px-3 py-2 text-sm font-semibold text-zinc-700">{irmMessage}</div> : null}
          <div className="mt-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white/85">
            <div className="max-h-[560px] overflow-auto">
              <table className="w-full min-w-[700px] text-left">
                <thead className="sticky top-0 z-10 bg-zinc-50 text-[11px] font-bold uppercase tracking-wide text-zinc-500">
                  <tr><th className="px-3 py-2">School</th><th className="px-3 py-2">Status</th><th className="w-[160px] px-3 py-2">IRM</th><th className="w-[110px] px-3 py-2 text-right">Action</th></tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {irmSchools.map(school => {
                    const currentValue = school.irm === null || school.irm === undefined ? '' : String(school.irm);
                    const draftValue = String(irmDrafts[school.id] ?? '');
                    const changed = draftValue.trim() !== currentValue.trim();
                    const inactive = school.active === false || Boolean(school.mergedInto);
                    return (
                      <tr key={school.id} className={inactive ? 'bg-zinc-50/80 text-zinc-500' : 'text-zinc-900'}>
                        <td className="px-3 py-2"><div className="text-sm font-bold">{school.name}</div>{school.district ? <div className="mt-0.5 text-xs text-zinc-400">{school.district}</div> : null}</td>
                        <td className="px-3 py-2 text-xs font-semibold">{school.mergedInto ? 'Merged' : school.active === false ? 'Inactive' : 'Active'}</td>
                        <td className="px-3 py-2"><input type="number" min="0" step="any" value={draftValue} onChange={event => setIrmDrafts(current => ({ ...current, [school.id]: event.target.value }))} className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-bold text-zinc-900 outline-none focus:border-[#AEBB9E]" placeholder="Blank" /></td>
                        <td className="px-3 py-2 text-right"><button type="button" disabled={!changed || irmSavingId === school.id} onClick={() => saveSchoolIrm(school)} className="rounded-xl bg-zinc-900 px-3 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-35">{irmSavingId === school.id ? 'Saving…' : 'Save IRM'}</button></td>
                      </tr>
                    );
                  })}
                  {!irmSchools.length ? <tr><td colSpan={4} className="px-3 py-6 text-center text-sm text-zinc-500">No schools match this search.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </div>
          <div className="mt-2 text-xs font-medium text-zinc-500">{irmSchools.length} school{irmSchools.length === 1 ? '' : 's'} shown. Merged/inactive rows are labeled so they are not mistaken for active canonical accounts.</div>
        </div>
      </AdminDisclosure>

      <AdminDisclosure label="Unlinked Events" summary="Repair events that do not yet have a canonical School List link.">
      <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <h3 className="font-semibold text-zinc-950">Unlinked Events</h3>{skippedUnlinkedEventIds.length ? <button type="button" onClick={restoreSkippedUnlinkedEvents} className="mt-2 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold text-zinc-600">Show skipped ({skippedUnlinkedEventIds.length})</button> : null}
            <p className="mt-1 max-w-2xl text-sm leading-6 text-zinc-600">Admin-only repair tool for events that do not have a true School List link yet. Suggestions use name matching; linking only updates the selected event record.</p>
          </div>
          <input value={unlinkedSearch} onChange={event => setUnlinkedSearch(event.target.value)} placeholder="Search unlinked events..." className="w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E] md:w-72" />
        </div>
        {unlinkedMessage ? <p className="mt-3 rounded-2xl border border-zinc-200 bg-cream/70 p-2 text-sm text-zinc-700">{unlinkedMessage}</p> : null}
        <div className="mt-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white/80">
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[900px] text-left">
              <thead className="sticky top-0 z-10 bg-zinc-50 text-[11px] font-bold uppercase tracking-wide text-zinc-500">
                <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Event</th><th className="px-3 py-2">Suggested School</th><th className="px-3 py-2">Link To</th><th className="px-3 py-2 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {unlinkedEventCandidates.length ? unlinkedEventCandidates.map(({ event, suggestion }) => {
                  const selectedSchoolId = manualSchoolSelections[event.supabaseId] || suggestion?.id || '';
                  return (
                    <tr key={event.supabaseId || event.id} className="text-zinc-900">
                      <td className="whitespace-nowrap px-3 py-2 text-sm font-semibold text-zinc-700">{formatDate(event.date)}</td>
                      <td className="px-3 py-2"><div className="text-sm font-semibold text-zinc-950">{event.title}</div><div className="mt-0.5 text-xs text-zinc-500">{event.type || 'Event'}{event.canonicalSchool ? ` · Current text: ${event.canonicalSchool}` : ''}</div></td>
                      <td className="px-3 py-2 text-sm text-zinc-700">{suggestion ? suggestion.name : <span className="text-zinc-400">No clear suggestion</span>}</td>
                      <td className="px-3 py-2">
                        <select value={selectedSchoolId} onChange={changeEvent => setManualSchoolSelections(prev => ({ ...prev, [event.supabaseId]: changeEvent.target.value }))} className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]">
                          <option value="">Choose school...</option>
                          {activeVisibleSchools.map(school => <option key={school.id || school.name} value={school.id}>{school.name}</option>)}
                        </select>
                      </td>
                      <td className="px-3 py-2 text-right"><div className="flex flex-col items-end gap-1.5"><button type="button" disabled={!selectedSchoolId || linkingEventId === event.supabaseId} onClick={() => linkUnlinkedEventToSchool(event, selectedSchoolId)} className="rounded-xl bg-zinc-900 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-zinc-800 disabled:bg-zinc-300">{linkingEventId === event.supabaseId ? 'Linking...' : 'Link Event'}</button><button type="button" onClick={() => skipUnlinkedEvent(event)} className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold text-zinc-600 hover:bg-zinc-50">Skip</button></div></td>
                    </tr>
                  );
                }) : <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-zinc-500">No unlinked events match this search.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <p className="mt-2 text-xs text-zinc-500">Showing up to 75 unique unlinked event/date combinations. This tool does not delete, rename, or bulk-link duplicate rows.</p>
      </div>

      </AdminDisclosure>

      <AdminDisclosure label="Staff Directory Manager" summary="Team Member contact information and photographer/assistant directory roles.">
      <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="font-semibold text-zinc-950">Staff Directory Manager</h3>
            <p className="mt-1 text-sm text-zinc-600">Compact editor for Team Members contact info.</p>
          </div>
          <button type="button" onClick={reloadTeamMembers} disabled={staffSaving} className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-bold text-zinc-900 shadow-sm hover:bg-zinc-50 disabled:opacity-60">Reload</button>
        </div>

        <form onSubmit={saveStaffMember} className="mt-3 grid gap-2 lg:grid-cols-[1fr_1.2fr_1fr_150px_auto]">
          <input value={newStaff.name} onChange={event => setNewStaff(prev => ({ ...prev, name: event.target.value }))} placeholder="Name" className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
          <input value={newStaff.email} onChange={event => setNewStaff(prev => ({ ...prev, email: event.target.value }))} placeholder="Email" type="email" className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
          <input value={newStaff.phone} onChange={event => setNewStaff(prev => ({ ...prev, phone: event.target.value }))} placeholder="Phone" className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#AEBB9E]" />
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-700">
            {STAFF_ROLE_OPTIONS.map(option => (
              <label key={option.value} className="inline-flex items-center gap-1">
                <input type="checkbox" checked={newStaff.roles.includes(option.value)} onChange={event => setNewStaff(prev => ({ ...prev, roles: event.target.checked ? Array.from(new Set([...(prev.roles || []), option.value])) : (prev.roles || []).filter(role => role !== option.value) }))} />
                {option.label}
              </label>
            ))}
          </div>
          <button type="submit" disabled={staffSaving} className="rounded-xl bg-zinc-900 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-zinc-800 disabled:bg-zinc-400">Add</button>
        </form>

        {staffMessage ? <p className="mt-3 rounded-2xl border border-zinc-200 bg-cream/70 p-2 text-sm text-zinc-700">{staffMessage}</p> : null}

        <div className="mt-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white/80">
          <div className="max-h-[360px] overflow-auto">
            <table className="w-full min-w-[900px] text-left">
              <thead className="sticky top-0 z-10 bg-zinc-50 text-[11px] font-bold uppercase tracking-wide text-zinc-500">
                <tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Roles</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Active</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {activeStaffMembers.map(member => {
                  const builtin = (member.originalRows || []).every(row => String(row.id || '').startsWith('builtin-'));
                  return (
                    <tr key={member.id || member.name} className={`${member.active === false ? 'bg-zinc-50 text-zinc-400' : 'text-zinc-900'}`}>
                      <td className="px-3 py-1.5"><input defaultValue={member.name || ''} onBlur={event => event.target.value !== (member.name || '') ? updateStaffGroup(member, { name: normalizeMemberName(event.target.value) }) : null} disabled={staffSaving || builtin} className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-sm font-semibold outline-none focus:border-[#AEBB9E] disabled:opacity-60" /></td>
                      <td className="px-3 py-1.5"><input defaultValue={member.email || ''} onBlur={event => event.target.value !== (member.email || '') ? updateStaffGroup(member, { email: event.target.value.trim().toLowerCase() || null }) : null} disabled={staffSaving || builtin} placeholder="Email" type="email" className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-sm outline-none focus:border-[#AEBB9E] disabled:opacity-60" /></td>
                      <td className="px-3 py-1.5"><input defaultValue={member.phone || ''} onBlur={event => event.target.value !== (member.phone || '') ? updateStaffGroup(member, { phone: event.target.value.trim() || null }) : null} disabled={staffSaving || builtin} placeholder="Phone" className="w-full rounded-lg border border-zinc-200 bg-white px-2 py-1 text-sm outline-none focus:border-[#AEBB9E] disabled:opacity-60" /></td>
                      <td className="px-3 py-1.5">
                        <div className="flex flex-wrap gap-2 text-[11px] font-bold text-zinc-700">
                          {STAFF_ROLE_OPTIONS.map(option => (
                            <label key={option.value} className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2 py-1">
                              <input type="checkbox" checked={member.roles.includes(option.value) && member.roleRows?.[option.value]?.active !== false} disabled={staffSaving || builtin} onChange={event => setStaffRoleActive(member, option.value, event.target.checked)} />
                              {option.label}
                            </label>
                          ))}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-xs font-bold text-zinc-600">{builtin ? 'Built-in' : member.active === false ? 'Inactive' : 'Active'}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right">{!builtin ? <button type="button" onClick={() => setStaffGroupActive(member, member.active === false)} disabled={staffSaving} className={`${member.active === false ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'} rounded-full border px-2.5 py-1 text-[11px] font-black disabled:opacity-60`}>{member.active === false ? 'Enable' : 'Deactivate'}</button> : <span className="text-[11px] text-zinc-400">—</span>}</td>
                    </tr>
                  );
                })}
                {!activeStaffMembers.length ? <tr><td colSpan="6" className="p-4 text-sm text-zinc-500">No staff members loaded yet.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      </AdminDisclosure>

      <AdminDisclosure label="Users & Permissions" summary="Account roles, access status, and recent Scheduler activity.">
      <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-5 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <h3 className="font-semibold text-zinc-950">Users & Permissions</h3>
            <p className="mt-1 text-sm leading-6 text-zinc-600">Synced access list for everyone who has created a Supabase account, including their most recent recorded Scheduler activity.</p>
            {authEmail ? <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-emerald-700">Signed in as {authEmail}</p> : null}
          </div>
          <button type="button" onClick={loadAdminUsers} disabled={adminUsersSaving} className="rounded-2xl border border-zinc-200 bg-white px-4 py-2 text-sm font-semibold text-zinc-900 shadow-sm hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60">Reload Users</button>
        </div>

        <div className="mt-4 rounded-3xl border border-zinc-200 bg-cream/70 p-4">
          <h4 className="text-sm font-bold uppercase tracking-[0.16em] text-zinc-500">Role permissions</h4>
          <div className="mt-3 grid gap-2 text-sm text-zinc-700 md:grid-cols-2">
            <div className="rounded-2xl bg-white/70 px-3 py-2">Admin: full access</div>
            <div className="rounded-2xl bg-white/70 px-3 py-2">Photographer: can view and edit scheduling/details, but cannot access Admin, restore removed events, remove events, or merge schools</div>
            <div className="rounded-2xl bg-white/70 px-3 py-2">Assistant: view-only access; cannot add, edit, duplicate, assign, remove, restore, merge, or access Admin</div>
          </div>
          <p className="mt-3 text-xs text-zinc-500">Use Assistant for staff who should only view schedules and school information.</p>
        </div>

        <div className="mt-4 rounded-2xl border border-[#AEBB9E] bg-[#DDE8D2]/40 p-4 text-sm text-zinc-700">
          <strong>{adminUsers.filter(user => user.approval_status === 'pending').length} pending approval(s)</strong> · New employees must create their own account first. Choose their role, then approve the request. Disabled and denied accounts cannot load Scheduler data.
        </div>

        {adminUsersMessage ? <p className="mt-3 rounded-2xl border border-zinc-200 bg-cream/70 p-3 text-sm text-zinc-700">{adminUsersMessage}</p> : null}

        <div className="mt-4 overflow-hidden rounded-3xl border border-zinc-200">
          <div className="grid grid-cols-[1.1fr_1.3fr_190px_220px_120px] gap-3 bg-zinc-50 px-4 py-3 text-xs font-bold uppercase tracking-wide text-zinc-500 max-md:hidden">
            <div>Name</div><div>Email</div><div>Last Active</div><div>Role</div><div>Status</div>
          </div>
          <div className="divide-y divide-zinc-200 bg-white/80">
            {[...adminUsers].sort((a, b) => Number(b.approval_status === 'pending') - Number(a.approval_status === 'pending')).map(user => (
              <div key={user.id || user.email} className={`grid gap-3 px-4 py-3 md:grid-cols-[1.1fr_1.3fr_190px_220px_120px] md:items-center ${user.active === false ? 'bg-zinc-50 text-zinc-400' : 'text-zinc-900'}`}>
                <div>
                  <div className="font-semibold">{user.name || user.email}</div>
                  <div className="text-xs text-zinc-500 md:hidden">{user.email}</div>
                  <div className="mt-0.5 text-[11px] font-semibold text-zinc-400 md:hidden">Last active: {user.last_active_at ? formatEventMetaDateTime(user.last_active_at) : 'Not recorded yet'}</div>
                </div>
                <div className="text-sm text-zinc-600 max-md:hidden">{user.email}</div>
                <div className="text-xs font-semibold text-zinc-600 max-md:hidden">{user.last_active_at ? formatEventMetaDateTime(user.last_active_at) : <span className="text-zinc-400">Not recorded yet</span>}</div>
                <select value={normalizePermissionRole(user.role || 'photographer')} disabled={adminUsersSaving || user.email.toLowerCase() === String(authEmail || '').toLowerCase()} onChange={event => updateAdminUser(user.id, { role: event.target.value })} className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-[#AEBB9E] disabled:opacity-60">
                  {USER_PERMISSION_ROLES.map(label => <option key={label} value={USER_PERMISSION_ROLE_VALUES[label]}>{label}</option>)}
                </select>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold">{({pending:'Pending approval', approved:'Approved', denied:'Denied', disabled:'Disabled'})[user.approval_status] || 'Unknown'}</span>
                  {user.email.toLowerCase() === String(authEmail || '').toLowerCase() ? <span className="text-xs text-zinc-500">Your account</span> : user.approval_status === 'approved' ? (
                    <button type="button" disabled={adminUsersSaving} onClick={() => { if (window.confirm(`Disable access for ${user.email}?`)) updateAdminUser(user.id, { action: 'disable' }); }} className="rounded-xl border border-rose-200 bg-rose-50 px-2 py-2 text-xs font-bold text-rose-700 disabled:opacity-50">Disable</button>
                  ) : (
                    <>
                      <button type="button" disabled={adminUsersSaving || !user.auth_user_id} onClick={() => { if (window.confirm(`Grant Scheduler access to ${user.email} as ${USER_PERMISSION_ROLE_LABELS[user.role] || user.role}?`)) updateAdminUser(user.id, { action: user.approval_status === 'disabled' ? 'enable' : 'approve' }); }} className="rounded-xl border border-emerald-200 bg-emerald-50 px-2 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50">{user.approval_status === 'disabled' ? 'Enable' : 'Approve'}</button>
                      {user.approval_status === 'pending' ? <button type="button" disabled={adminUsersSaving} onClick={() => { if (window.confirm(`Deny access for ${user.email}?`)) updateAdminUser(user.id, { action: 'deny' }); }} className="rounded-xl border border-rose-200 bg-white px-2 py-2 text-xs font-bold text-rose-700 disabled:opacity-50">Deny</button> : null}
                    </>
                  )}
                </div>
              </div>
            ))}
            {!adminUsers.length ? (
              <div className="p-4 text-sm text-zinc-500">No users loaded yet. Run the auth sync migration SQL, then reload users.</div>
            ) : null}
          </div>
        </div>
      </div>

      </AdminDisclosure>

      <AdminDisclosure label="Current Load Status" summary="Live event/school loading messages and recovery status.">
      <div className="rounded-[2rem] border border-zinc-200 bg-white/70 p-5 shadow-sm">
        <h3 className="font-semibold text-zinc-950">Current load status</h3>
        <div className="mt-3 space-y-2 text-sm leading-6 text-zinc-600">
          <p><strong>Events:</strong> {eventsMessage || 'No event load message yet.'}</p>
          <p><strong>Schools:</strong> {schoolsMessage || 'No school load message yet.'}</p>
          <p><strong>Safety note:</strong> Removed events are soft-deleted, meaning they are hidden from the main calendar but still visible in recovery/export data.</p>
        </div>
      </div>      </AdminDisclosure>

    </div>
  );
}

// Mount the entire workspace only after a fresh database authorization check.
// A revoked/changed identity unmounts the workspace, including Schedule Live and cached UI state.
export default function SchedulerApp() {
  const [access, setAccess] = useState({ status: 'checking' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const supabase = createClient();
    if (!supabase) { setAccess({ status: 'error' }); return; }
    let disposed = false;
    let generation = 0;
    let identity = null;
    let referenceIdentity = null;
    let busy = false;
    const check = async () => {
      if (disposed || busy) return;
      busy = true;
      const ticket = ++generation;
      const current = () => !disposed && ticket === generation;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => {
        if (!current()) return;
        ++generation;
        controller.abort();
        busy = false;
        referenceIdentity = null;
        loadApprovedReferenceData(null);
        setAccess({ status: 'error' });
      }, 12000);
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (!current()) return;
        if (sessionError) throw sessionError;
        const user = data.session?.user;
        if (!user) { identity = null; referenceIdentity = null; loadApprovedReferenceData(null); setAccess({ status: 'login' }); return; }
        if (identity !== user.id) { identity = user.id; referenceIdentity = null; loadApprovedReferenceData(null); setAccess({ status: 'checking' }); }
        const { data: result, error } = await supabase.rpc('scheduler_my_access').abortSignal(controller.signal);
        if (!current()) return;
        if (error) throw error;
        if (result?.status !== 'approved' || result?.active !== true || !['admin','photographer','assistant'].includes(result?.role)) {
          referenceIdentity = null;
          loadApprovedReferenceData(null);
          setAccess({ status: ['pending','denied','disabled'].includes(result?.status) ? result.status : 'pending' });
          return;
        }
        if (referenceIdentity !== user.id) {
          const response = await fetch('/api/scheduler-reference-data', { cache: 'no-store', signal: controller.signal });
          if (!current()) return;
          if (!response.ok) throw new Error('Reference authorization failed');
          const reference = await response.json();
          if (!current()) return;
          loadApprovedReferenceData(reference);
          referenceIdentity = user.id;
        }
        setAccess(previous => previous.status === 'approved' && previous.id === user.id && previous.role === result.role ? previous : { status: 'approved', id: user.id, role: result.role });
      } catch (error) {
        if (current()) { referenceIdentity = null; loadApprovedReferenceData(null); setAccess({ status: 'error' }); }
      } finally {
        window.clearTimeout(timeout);
        if (ticket === generation) busy = false;
      }
    };
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (disposed || event === 'INITIAL_SESSION') return;
      if (!session || (identity && session.user.id !== identity)) {
        ++generation;
        busy = false;
        identity = null;
        loadApprovedReferenceData(null);
        referenceIdentity = null;
        setAccess({ status: session ? 'checking' : 'login' });
      }
      // Do not await another Supabase operation inside an auth callback.
      window.setTimeout(check, 0);
    });
    const timer = window.setInterval(check, 15000);
    const onFocus = () => { if (document.visibilityState === 'visible') check(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    check();
    return () => { disposed = true; ++generation; window.clearInterval(timer); listener?.subscription?.unsubscribe(); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [retry]);
  if (access.status === 'approved') return <SchedulerWorkspace key={access.id} approvedRole={access.role} />;
  const messages = {
    checking: ['Checking access…', 'Verifying your Scheduler account.'],
    login: ['Sign in required', 'Scheduler is available only to approved employees.'],
    pending: ['Account Pending Approval', 'A Scheduler administrator must approve your account before you can access Scheduler.'],
    denied: ['Access Denied', 'Your account has not been approved. Contact a Scheduler administrator.'],
    disabled: ['Account Disabled', 'Your Scheduler access has been disabled. Contact a Scheduler administrator.'],
    error: ['Access could not be verified', 'Scheduler is locked until access can be verified. Contact an administrator or retry.']
  };
  const [heading, description] = messages[access.status] || messages.error;
  return <main className="min-h-screen bg-cream px-4 py-16 text-zinc-900"><section className="mx-auto max-w-md space-y-4 rounded-[2rem] border border-zinc-200 bg-white p-7 text-center shadow-sm"><div className="text-xs font-bold uppercase tracking-widest text-[#557D50]">iSmile Scheduler</div><h1 className="text-2xl font-bold">{heading}</h1><p className="text-sm leading-6 text-zinc-600">{description}</p>{access.status === 'login' ? <a className="inline-block rounded-xl bg-zinc-900 px-5 py-3 text-sm font-bold text-white" href="/login">Sign in</a> : <div className="flex flex-wrap justify-center gap-2"><button type="button" className="rounded-xl border px-4 py-2 text-sm font-semibold" onClick={() => { setAccess({ status: 'checking' }); setRetry(value => value + 1); }}>Check access</button><button type="button" className="rounded-xl border px-4 py-2 text-sm font-semibold" onClick={async () => { await createClient()?.auth.signOut(); window.location.href='/login'; }}>Sign out</button></div>}</section></main>;
}

function SchedulerWorkspace({ approvedRole }) {
  const [activeTab, setActiveTab] = useState('Calendar View');
  const [calendarMode, setCalendarMode] = useState('Month');
  const [overviewMode, setOverviewMode] = useState('Month');
  const [month, setMonth] = useState(monthKey(todayKey()));
  const [selectedDate, setSelectedDate] = useState(todayKey());
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [editingEvent, setEditingEvent] = useState(null);
  const [duplicatingEvent, setDuplicatingEvent] = useState(null);
  const [quickAssignment, setQuickAssignment] = useState(null);
  const [photographers, setPhotographers] = useState(uniqueCanonicalPhotographers(PHOTOGRAPHERS));
  const [assistants, setAssistants] = useState(ASSISTANTS);
  const [teamMembersMessage, setTeamMembersMessage] = useState('Loading team members from Supabase...');
  const [staffMembers, setStaffMembers] = useState(builtInStaffMembers());
  const [supabaseEvents, setSupabaseEvents] = useState([]);
  const [supabaseEventsLoaded, setSupabaseEventsLoaded] = useState(false);
  const [eventsRefreshing, setEventsRefreshing] = useState(false);
  const [eventsLoadError, setEventsLoadError] = useState('');
  const [localManualEvents, setLocalManualEvents] = useState([]);
  const [eventsMessage, setEventsMessage] = useState('Loading events from Supabase...');
  const [addingEvent, setAddingEvent] = useState(false);
  const [addingEventDefaultDate, setAddingEventDefaultDate] = useState(todayKey());
  const [selectedSchoolName, setSelectedSchoolName] = useState('');
  const [schools, setSchools] = useState([]);
  const [schoolsMessage, setSchoolsMessage] = useState('Loading schools from Supabase...');
  const [authReady, setAuthReady] = useState(false);
  const [authEmail, setAuthEmail] = useState(null);
  const currentUserRole = approvedRole;
  const [initialLoading, setInitialLoading] = useState(true);
  const [rolloutCapacityOverrides, setRolloutCapacityOverrides] = useState({});
  const supabaseEventsRef = useRef([]);
  const supabaseEventsLoadedRef = useRef(false);
  const eventsLoadPromiseRef = useRef(null);
  const schoolsLoadPromiseRef = useRef(null);
  const teamMembersLoadPromiseRef = useRef(null);
  const rolloutLoadPromiseRef = useRef(null);

  useEffect(() => {
    supabaseEventsRef.current = supabaseEvents;
  }, [supabaseEvents]);

  useEffect(() => {
    supabaseEventsLoadedRef.current = supabaseEventsLoaded;
  }, [supabaseEventsLoaded]);

  useEffect(() => {
    setLocalManualEvents(loadLocalManualEvents());
  }, []);

  useEffect(() => {
    if (!authEmail || !hasSupabaseEnv()) return undefined;
    const supabase = createClient();
    if (!supabase) return undefined;

    const HEARTBEAT_MS = 10 * 60 * 1000;
    let disposed = false;
    let inFlight = false;
    let lastSentAt = 0;

    const touchLastActive = async (force = false) => {
      const now = Date.now();
      if (disposed || inFlight || (!force && now - lastSentAt < HEARTBEAT_MS)) return;
      inFlight = true;
      try {
        const { error } = await supabase.rpc('touch_scheduler_last_active');
        if (!error) lastSentAt = now;
        else console.warn('Could not update Scheduler Last Active', error);
      } catch (error) {
        console.warn('Could not update Scheduler Last Active', error);
      } finally {
        inFlight = false;
      }
    };

    const recordInteraction = () => { touchLastActive(false); };
    const recordVisibility = () => {
      if (document.visibilityState === 'visible') touchLastActive(false);
    };

    touchLastActive(true);
    window.addEventListener('pointerdown', recordInteraction, { passive: true });
    window.addEventListener('keydown', recordInteraction);
    window.addEventListener('touchstart', recordInteraction, { passive: true });
    document.addEventListener('visibilitychange', recordVisibility);

    return () => {
      disposed = true;
      window.removeEventListener('pointerdown', recordInteraction);
      window.removeEventListener('keydown', recordInteraction);
      window.removeEventListener('touchstart', recordInteraction);
      document.removeEventListener('visibilitychange', recordVisibility);
    };
  }, [authEmail]);

  const runCoalescedLoad = (promiseRef, loader) => {
    if (promiseRef.current) return promiseRef.current;
    const promise = Promise.resolve()
      .then(loader)
      .finally(() => {
        if (promiseRef.current === promise) promiseRef.current = null;
      });
    promiseRef.current = promise;
    return promise;
  };

  const loadEventsFromSupabase = async () => {
    // v2.11b loading rule: keep the known-fast v2.10 event read pattern, but make
    // the publication atomic and coalesce concurrent auth/startup refreshes. This
    // prevents competing loads from temporarily replacing the Calendar/Board with
    // different snapshots, without forcing a full-table pagination crawl before
    // Scheduler can open.
    if (eventsLoadPromiseRef.current) return eventsLoadPromiseRef.current;

    const runLoad = async () => {
      if (!hasSupabaseEnv()) {
        setEventsMessage('Supabase is not connected yet. New events will not be shared.');
        return false;
      }

      const supabase = createClient();
      if (!supabase) {
        setEventsMessage('Supabase client was not available. New events will not be shared.');
        return false;
      }

      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) {
        const localBackup = loadLocalManualEvents();
        setLocalManualEvents(localBackup);
        setEventsMessage(`Waiting for login before loading Supabase events${localBackup.length ? ` (${localBackup.length} browser safety backup event${localBackup.length === 1 ? '' : 's'} retained locally; not used as the current schedule)` : ''}.`);
        return false;
      }

      setEventsRefreshing(true);
      setEventsLoadError('');

      const withTimeout = async (promise, label, timeoutMs = 20000) => {
        let timeoutId;
        try {
          return await Promise.race([
            Promise.resolve(promise),
            new Promise((_, reject) => {
              timeoutId = window.setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
            })
          ]);
        } finally {
          if (timeoutId) window.clearTimeout(timeoutId);
        }
      };

      try {
        // These are the same event sources v2.10 used successfully in production.
        // Run them together instead of serially, then merge/dedupe off-screen and
        // publish exactly once when all reads have completed.
        const [baseResult, googleResult, manualResult] = await Promise.all([
          withTimeout(
            supabase.from('events').select('*').order('date', { ascending: true }),
            'Main schedule read'
          ),
          withTimeout(
            supabase.from('events').select('*').eq('source', 'google_calendar_import').order('date', { ascending: true }),
            'Google-import schedule read'
          ),
          withTimeout(
            supabase.from('events').select('*').or('source.eq.manual_app,source.eq.app,client_event_id.like.custom-%').order('created_at', { ascending: false }),
            'Manual-event schedule read'
          )
        ]);

        if (baseResult.error) throw baseResult.error;
        if (googleResult.error) console.warn('Could not explicitly load Google Calendar imported events', googleResult.error);
        if (manualResult.error) console.warn('Could not explicitly load manual events from Supabase', manualResult.error);

        const rowsBySupabaseId = new Map();
        [
          ...(baseResult.data || []),
          ...(googleResult.error ? [] : (googleResult.data || [])),
          ...(manualResult.error ? [] : (manualResult.data || []))
        ].forEach(row => {
          if (row?.id) rowsBySupabaseId.set(row.id, row);
        });

        const combinedRows = Array.from(rowsBySupabaseId.values());
        const finalRows = dedupeSupabaseEventRowsByStableIdentity(combinedRows);
        const duplicateStableIdentityCount = Math.max(0, combinedRows.length - finalRows.length);
        const loadedEvents = finalRows.map(row => ({ ...supabaseRowToEvent(row), localBackupOnly: false }));

        // Once a complete snapshot is already visible, never replace it with a
        // dramatically smaller refresh. A transient auth/RLS/read problem should
        // leave the last known-good schedule on screen rather than making schools
        // appear to disappear.
        const previousCount = supabaseEventsRef.current.length;
        const nextCount = loadedEvents.length;
        const suspiciousShrink = supabaseEventsLoadedRef.current
          && previousCount >= 20
          && nextCount <= Math.floor(previousCount * 0.82)
          && (previousCount - nextCount) >= 10;

        if (suspiciousShrink) {
          const msg = `Scheduler received an incomplete-looking refresh (${nextCount} of ${previousCount} known event rows), so it kept the last complete schedule.`;
          console.warn(msg);
          setEventsMessage(`${msg} Use Reload Supabase Events to try again.`);
          setEventsRefreshing(false);
          return false;
        }

        if (duplicateStableIdentityCount) {
          console.warn(`Ignored ${duplicateStableIdentityCount} duplicate Supabase event row${duplicateStableIdentityCount === 1 ? '' : 's'} with the same client_event_id while building the current schedule.`);
        }

        // Atomic publish: this is the only point where the visible shared schedule
        // is replaced by the newly loaded snapshot.
        supabaseEventsRef.current = loadedEvents;
        supabaseEventsLoadedRef.current = true;
        setSupabaseEvents(loadedEvents);
        setSupabaseEventsLoaded(true);
        setEventsLoadError('');

        const localBackup = loadLocalManualEvents();
        const localOnlyBackup = localBackup.filter(localEvent => !loadedEvents.some(loaded => loaded.id === localEvent.id || loaded.supabaseId === localEvent.supabaseId));
        setLocalManualEvents(localOnlyBackup);

        const manualCount = finalRows.filter(row => row.source === 'manual_app' || row.source === 'app' || row.client_event_id?.startsWith('custom-')).length;
        const googleImportCount = finalRows.filter(row => row.source === 'google_calendar_import').length;
        const localOnlyCount = localOnlyBackup.length;
        setEventsMessage(`Loaded ${finalRows.length} authoritative Supabase events, including ${manualCount} manual event${manualCount === 1 ? '' : 's'} and ${googleImportCount} Google Calendar import event${googleImportCount === 1 ? '' : 's'}${duplicateStableIdentityCount ? `; ignored ${duplicateStableIdentityCount} duplicate row${duplicateStableIdentityCount === 1 ? '' : 's'} with the same stable event ID` : ''}${localOnlyCount ? `; ${localOnlyCount} browser safety backup${localOnlyCount === 1 ? '' : 's'} retained locally but excluded from the current schedule` : ''}.`);
        setEventsRefreshing(false);
        return true;
      } catch (error) {
        console.error('Could not load the complete Supabase schedule', error);
        const msg = error?.message || 'Unexpected schedule loading error.';
        setEventsLoadError(msg);
        setEventsMessage(`Could not load the complete Supabase schedule: ${msg} ${supabaseEventsLoadedRef.current ? 'The last complete schedule is still being shown.' : 'No partial schedule was displayed.'}`);
        setEventsRefreshing(false);
        return false;
      }
    };

    const promise = runLoad()
      .finally(() => {
        if (eventsLoadPromiseRef.current === promise) eventsLoadPromiseRef.current = null;
      });

    eventsLoadPromiseRef.current = promise;
    return promise;
  };

  const loadSchoolsFromSupabase = () => runCoalescedLoad(schoolsLoadPromiseRef, async () => {
    if (!hasSupabaseEnv()) {
      setSchools([]);
      setSchoolsMessage('Supabase is not connected. School List data is not being loaded; built-in historical data will not be substituted.');
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setSchools([]);
      setSchoolsMessage('Supabase client was not available. School List data is not being loaded; built-in historical data will not be substituted.');
      return;
    }

    const { data, error } = await supabase
      .from('schools')
      .select('*')
      .order('name', { ascending: true });

    if (error) {
      console.warn('Could not load schools from Supabase', error);
      setSchoolsMessage(`Could not load schools from Supabase: ${error.message}. Existing in-memory School List data was preserved; no historical fallback was applied.`);
      return;
    }

    if (!data?.length) {
      // DATA-INTEGRITY GUARD: Never seed or upsert the built-in historical school
      // list at runtime. An empty SELECT can be caused by auth/RLS timing or a
      // temporary permissions problem; treating it as an empty table previously
      // re-applied old names, blank contacts/notes, and active=true over canonical
      // Supabase rows. Keep the UI empty and surface the problem instead.
      setSchools([]);
      setSchoolsMessage('CRITICAL: Supabase returned zero School List rows. Automatic starter-data seeding is disabled to protect saved names, merges, contacts, addresses, and notes. Refresh after confirming login/permissions.');
      return;
    }

    const loadedSchools = dedupeLoadedSchools(data || []);
    setSchools(loadedSchools);
    setSchoolsMessage(`Loaded ${loadedSchools.length} protected School List row${loadedSchools.length === 1 ? '' : 's'} from Supabase.`);
  });

  const loadRolloutCapacityOverrides = () => runCoalescedLoad(rolloutLoadPromiseRef, async () => {
    if (!hasSupabaseEnv()) {
      setRolloutCapacityOverrides({});
      return;
    }
    const supabase = createClient();
    if (!supabase) return;
    const { data, error } = await supabase
      .from('rollout_capacity_overrides')
      .select('week_start, capacity')
      .order('week_start', { ascending: true });
    if (error) {
      // The controller migration may not be installed yet. Default capacity 25
      // remains safe and operational; never let a settings read break Scheduler.
      console.warn('Could not load rollout capacity overrides', error);
      return;
    }
    const next = {};
    (data || []).forEach(row => {
      const capacity = Number(row?.capacity);
      if (!row?.week_start || !Number.isInteger(capacity) || capacity < MIN_WEEKLY_ROLLOUT_CAPACITY || capacity > MAX_WEEKLY_ROLLOUT_CAPACITY) return;
      const normalizedWeekStart = getSundayStart(row.week_start);
      const sourceDay = new Date(`${row.week_start}T12:00:00`).getDay();
      // Prefer a native Sunday-keyed v1.97+ override if both it and a legacy
      // Monday-keyed override exist for the same Sunday–Saturday week.
      if (sourceDay === 0 || next[normalizedWeekStart] === undefined) next[normalizedWeekStart] = capacity;
    });
    setRolloutCapacityOverrides(next);
  });

  const loadTeamMembersFromSupabase = () => runCoalescedLoad(teamMembersLoadPromiseRef, async () => {
    if (!hasSupabaseEnv()) {
      setTeamMembersMessage('Supabase is not connected yet. Using the built-in team member list.');
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setTeamMembersMessage('Supabase client was not available. Using the built-in team member list.');
      return;
    }

    const { data, error } = await supabase
      .from('staff_members')
      .select('*')
      .order('name', { ascending: true });

    if (error) {
      console.warn('Could not load team members from Supabase', error);
      setTeamMembersMessage(`Could not load team members from Supabase: ${error.message}. Using the built-in list for now.`);
      return;
    }

    if (!data?.length) {
      const { data: allowed } = await supabase.rpc('scheduler_access_allowed');
      if (allowed !== true) return;
      const seedRows = [
        ...PHOTOGRAPHERS.map(name => ({ name, role: 'photographer', title: null, email: null, phone: null, active: true })),
        ...ASSISTANTS.map(name => ({ name, role: 'assistant', title: null, email: null, phone: null, active: true }))
      ];

      const { error: seedError } = await supabase.from('staff_members').insert(seedRows);

      if (seedError) {
        console.warn('Could not seed team members into Supabase', seedError);
        setTeamMembersMessage(`Supabase team member table is empty, but seeding failed: ${seedError.message}. Check staff_members permissions.`);
        return;
      }

      setStaffMembers(seedRows.map((row, index) => ({ ...row, id: `seeded-${index}` })).sort((a, b) => a.name.localeCompare(b.name)));
      setPhotographers(uniqueCanonicalPhotographers(PHOTOGRAPHERS).sort((a, b) => a.localeCompare(b)));
      setAssistants([...ASSISTANTS].sort((a, b) => a.localeCompare(b)));
      setTeamMembersMessage('Seeded the starter photographers and assistants into Supabase.');
      return;
    }

    const loadedStaffMembers = (data || []).map(member => ({
      id: member.id,
      name: member.name,
      title: member.title || '',
      email: member.email || '',
      phone: member.phone || '',
      role: member.role,
      active: member.active !== false,
      createdAt: member.created_at,
      updatedAt: member.updated_at
    })).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

    const activePhotographers = uniqueCanonicalPhotographers(loadedStaffMembers
      .filter(member => member.active && member.role === 'photographer')
      .map(member => member.name))
      .sort((a, b) => a.localeCompare(b));

    const activeAssistants = loadedStaffMembers
      .filter(member => member.active && member.role === 'assistant')
      .map(member => member.name)
      .sort((a, b) => a.localeCompare(b));

    setStaffMembers(loadedStaffMembers);
    setPhotographers(activePhotographers);
    setAssistants(activeAssistants);
    setTeamMembersMessage(`Loaded ${loadedStaffMembers.length} staff member${loadedStaffMembers.length === 1 ? '' : 's'} from Supabase.`);
  });

  useEffect(() => {
    const localBackup = loadLocalManualEvents();
    setLocalManualEvents(localBackup);

    if (!hasSupabaseEnv()) {
      setAuthReady(true);
      loadTeamMembersFromSupabase();
      loadSchoolsFromSupabase();
      loadEventsFromSupabase();
      window.setTimeout(() => setInitialLoading(false), 500);
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setAuthReady(true);
      loadTeamMembersFromSupabase();
      loadSchoolsFromSupabase();
      loadEventsFromSupabase();
      window.setTimeout(() => setInitialLoading(false), 500);
      return;
    }

    let cancelled = false;

    const loadAfterAuth = async (label = 'initial') => {
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;

      setAuthReady(true);
      setAuthEmail(data.session?.user?.email || null);

      if (!data.session) {
        setEventsMessage(`Please log in to load shared Supabase events${localBackup.length ? ` (${localBackup.length} browser safety backup event${localBackup.length === 1 ? '' : 's'} retained locally; not used as the current schedule)` : ''}.`);
        setInitialLoading(false);
        return;
      }

      // The Calendar's authoritative event snapshot is the critical startup path.
      // Team members, schools, and rollout settings are useful secondary resources,
      // but they should not keep the global "Scheduler is loading" banner up after
      // the complete schedule itself is ready. Start all four together, then release
      // the initial UI as soon as the event snapshot finishes safely.
      const secondaryLoads = Promise.allSettled([
        loadTeamMembersFromSupabase(),
        loadSchoolsFromSupabase(),
        loadRolloutCapacityOverrides()
      ]);
      await loadEventsFromSupabase();
      if (!cancelled) setInitialLoading(false);
      await secondaryLoads;
    };

    loadAfterAuth();

    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      setAuthReady(true);
      setAuthEmail(session?.user?.email || null);
      // Initial session data is already loaded by loadAfterAuth() above. Supabase
      // also emits INITIAL_SESSION when this listener attaches, and TOKEN_REFRESHED
      // is only an authentication maintenance event. Neither should trigger another
      // full Scheduler data refresh. A genuine SIGNED_IN event still refreshes the
      // shared resources so a newly signed-in user gets a current snapshot.
      if (session && event === 'SIGNED_IN') {
        loadTeamMembersFromSupabase();
        loadSchoolsFromSupabase();
        loadEventsFromSupabase();
        loadRolloutCapacityOverrides();
      }
    });

    return () => {
      cancelled = true;
      listener?.subscription?.unsubscribe();
    };
  }, []);

  const isValidEvent = (event) => event && typeof event.date === 'string' && event.date.length >= 10 && typeof event.title === 'string' && event.active !== false && event.source !== 'imported_code_baseline';
  const allEvents = useMemo(() => {
    if (hasSupabaseEnv()) {
      // Production/shared Scheduler rule: once authenticated, every schedule-facing
      // view reads the same authoritative Supabase event set. Browser backups are
      // retained for safety but are never merged into the live/current schedule.
      // If the authoritative read has not succeeded yet, show no alternate/stale
      // schedule rather than silently substituting bundled or browser-cached data.
      if (!authReady || !authEmail || !supabaseEventsLoaded) return [];
      return supabaseEvents.filter(event => event.active !== false).filter(isValidEvent);
    }

    // Local/dev fallback only when this build has no Supabase configuration.
    return mergeEventsById(EVENTS, localManualEvents).filter(isValidEvent);
  }, [supabaseEvents, supabaseEventsLoaded, localManualEvents, authReady, authEmail]);
  const removedEvents = useMemo(() => {
    if (hasSupabaseEnv() && authReady && !authEmail) return [];
    return supabaseEvents.filter(event => event.active === false);
  }, [supabaseEvents, authReady, authEmail]);
  const scheduleSnapshotPending = hasSupabaseEnv() && (!authReady || (Boolean(authEmail) && !supabaseEventsLoaded));
  const scheduleSnapshotFailed = hasSupabaseEnv() && authReady && Boolean(authEmail) && !supabaseEventsLoaded && Boolean(eventsLoadError);
  const handleScheduleEvent = async (event, previousEventOverride = null, { preserveSavedTimes = false } = {}) => {
    if (!canEditScheduler) {
      setEventsMessage('Your account has view-only access. Ask an Admin or Photographer to make scheduling changes.');
      return false;
    }
    const previousEvent = previousEventOverride || (event.duplicatedFromEventId && !event.supabaseId ? null : [...(supabaseEvents || []), ...(localManualEvents || [])].find(item =>
      item.id === event.id ||
      item.supabaseId === event.supabaseId ||
      (event.supabaseId && item.supabaseId === event.supabaseId)
    ));
    const notesChanged = String(previousEvent?.notes || '') !== String(event?.notes || '');
    const newNote = String(event?.newNote || '').trim();
    const isNewEvent = !event?.supabaseId && !previousEvent?.supabaseId;
    const existingHistory = event.history || previousEvent?.history || '';
    const isDuplicatedNewEvent = Boolean(event?.duplicatedFromEventId) && isNewEvent;
    const cleanExistingHistory = isDuplicatedNewEvent ? stripInternalEventMeta(existingHistory) : existingHistory;
    const historyWithCreator = isNewEvent && (isDuplicatedNewEvent || !/\[added_by_meta/.test(String(cleanExistingHistory || '')))
      ? [stripInternalEventMeta(cleanExistingHistory), makeEventAddedHistoryLine(authEmail)].filter(Boolean).join('\n')
      : cleanExistingHistory;
    const historyWithEdit = !isNewEvent
      ? [historyWithCreator, makeEventEditedHistoryLine(authEmail)].filter(Boolean).join('\n')
      : historyWithCreator;
    const eventWithId = {
      ...event,
      id: event.id || `custom-${Date.now()}`,
      notes: event.notes ?? previousEvent?.notes ?? '',
      history: historyWithEdit,
      noteAttribution: newNote
        ? appendNoteHistory(event.noteAttribution || previousEvent?.noteAttribution, authEmail, newNote)
        : (notesChanged && !isNewEvent
          ? markPlainPictureDayNoteEdited(event.noteAttribution || previousEvent?.noteAttribution, authEmail)
          : (event.noteAttribution || (notesChanged ? makeNoteAttribution(authEmail) : (previousEvent?.noteAttribution || null))))
    };

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setEventsMessage('Supabase is not connected, so this event could not be saved.');
      return false;
    }

    const row = eventToSupabaseRow({
      ...eventWithId,
      source: eventWithId.source || 'manual_app'
    });

    // Inline note edits must never overwrite timing fields, including changes
    // another staff member may have saved since this event was opened.
    if (preserveSavedTimes && eventWithId.supabaseId) {
      delete row.arrival_time;
      delete row.time;
    }

    try {
      const query = supabase.from('events');

      const result = eventWithId.supabaseId
        ? await query.update(row).eq('id', eventWithId.supabaseId).select().single()
        : await query.insert(row).select().single();

      const { data, error } = result;

      if (error) {
        console.error('Event save failed', error, row);
        setEventsMessage(`Could not save event to Supabase: ${error.message}.`);
        return false;
      }

      const savedEvent = supabaseRowToEvent(data);

      const readbackResult = await supabase
        .from('events')
        .select('*')
        .eq('id', data.id)
        .single();

      const readbackConfirmed = !readbackResult.error && Boolean(readbackResult.data);
      const confirmedEvent = readbackConfirmed ? { ...supabaseRowToEvent(readbackResult.data), localBackupOnly: false } : { ...savedEvent, localBackupOnly: true };

      // v1.91 Event Change History is append-only and intentionally separate from
      // the event row. The operational event save remains authoritative even if
      // audit logging is temporarily unavailable.
      const auditResult = await recordEventChangeLog(
        supabase,
        confirmedEvent.supabaseId || data.id,
        isNewEvent ? null : (preserveSavedTimes && previousEvent ? {
          ...previousEvent, arrivalTime: confirmedEvent.arrivalTime, time: confirmedEvent.time
        } : previousEvent),
        confirmedEvent,
        authEmail
      );

      if (readbackConfirmed) {
        // Keep a non-warning browser backup too. Supabase is still the source of truth,
        // but this protects the UI if a later refresh happens before auth/session readback finishes.
        saveLocalManualEvent({ ...confirmedEvent, localBackupOnly: false });
      } else {
        saveLocalManualEvent(confirmedEvent);
        console.warn('Event save returned data, but readback verification failed', readbackResult.error);
      }

      setLocalManualEvents(loadLocalManualEvents());
      setSupabaseEvents(prev => {
        const without = (prev || []).filter(item => item.id !== confirmedEvent.id && item.supabaseId !== confirmedEvent.supabaseId);
        return [...without, confirmedEvent].sort((a, b) => a.date.localeCompare(b.date));
      });

      setSelected(null);
      setEditingEvent(null);
      const auditWarning = auditResult.error ? ` Change History could not be recorded: ${auditResult.error.message}.` : '';
      setEventsMessage(
        (readbackConfirmed
          ? (eventWithId.supabaseId ? 'Event changes saved and verified in Supabase.' : `Event saved and verified in Supabase for ${formatDate(confirmedEvent.date)}.`)
          : `Event appeared to save, but Supabase readback could not verify it: ${readbackResult.error?.message || 'unknown readback error'}. It is shown with a warning until verified.`) + auditWarning
      );
      if (!eventWithId.supabaseId) {
        setMonth(monthKey(confirmedEvent.date));
        setSelectedDate(confirmedEvent.date);
        setActiveTab('Calendar View');
      } else if (activeTab === 'Calendar View') {
        setMonth(monthKey(confirmedEvent.date));
        setSelectedDate(confirmedEvent.date);
      }
      return confirmedEvent;
    } catch (unexpectedError) {
      console.error('Unexpected event save failure', unexpectedError, row);
      setEventsMessage(`Could not save event to Supabase: ${unexpectedError?.message || 'Unexpected error'}.`);
      return false;
    }
  };

  const handleRemoveEvent = async (event) => {
    if (!event?.supabaseId) {
      setEventsMessage('Imported historical events are read-only right now, so they cannot be removed yet.');
      return;
    }

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setEventsMessage('Supabase is not connected, so this event could not be removed.');
      return;
    }

    const { data, error } = await supabase
      .from('events')
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq('id', event.supabaseId)
      .select()
      .single();

    if (error) {
      setEventsMessage(`Could not remove event: ${error.message}`);
      return;
    }

    const removedEvent = supabaseRowToEvent(data);
    const auditResult = await recordEventChangeLog(supabase, removedEvent.supabaseId, event, removedEvent, authEmail);
    setSupabaseEvents(prev => (prev || []).map(item => item.supabaseId === removedEvent.supabaseId ? removedEvent : item));
    setSelected(null);
    setEventsMessage(`Event moved to Removed Events.${auditResult.error ? ` Change History could not be recorded: ${auditResult.error.message}.` : ''}`);
  };

  const handleRestoreEvent = async (event) => {
    if (!event?.supabaseId) return;

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setEventsMessage('Supabase is not connected, so this event could not be restored.');
      return;
    }

    const { data, error } = await supabase
      .from('events')
      .update({ active: true, updated_at: new Date().toISOString() })
      .eq('id', event.supabaseId)
      .select()
      .single();

    if (error) {
      setEventsMessage(`Could not restore event: ${error.message}`);
      return;
    }

    const restoredEvent = supabaseRowToEvent(data);
    const auditResult = await recordEventChangeLog(supabase, restoredEvent.supabaseId, event, restoredEvent, authEmail);
    setSupabaseEvents(prev => (prev || []).map(item => item.supabaseId === restoredEvent.supabaseId ? restoredEvent : item));
    setEventsMessage(`Event restored to the calendar.${auditResult.error ? ` Change History could not be recorded: ${auditResult.error.message}.` : ''}`);
    setMonth(monthKey(restoredEvent.date));
    setSelectedDate(restoredEvent.date);
    setActiveTab('Calendar View');
  };

  const handlePermanentDeleteEvent = async (event) => {
    if (!event?.supabaseId || !isAdminUser) return;
    const ok = window.confirm(`Permanently delete this removed event?\n\n${event.title}\n\nThis cannot be undone. Only use this for true duplicates or junk records.`);
    if (!ok) return;

    const supabase = createClient();
    if (!hasSupabaseEnv() || !supabase) {
      setEventsMessage('Supabase is not connected, so this event could not be permanently deleted.');
      return;
    }

    const { error } = await supabase
      .from('events')
      .delete()
      .eq('id', event.supabaseId)
      .eq('active', false);

    if (error) {
      setEventsMessage(`Could not permanently delete event: ${error.message}`);
      return;
    }

    setSupabaseEvents(prev => (prev || []).filter(item => item.supabaseId !== event.supabaseId));
    setEventsMessage('Removed event permanently deleted.');
  };

  const handleQuickAssignmentSave = async (event) => {
    const saved = await handleScheduleEvent(event);
    if (saved) {
      setQuickAssignment(null);
      setActiveTab('Overview');
    }
  };

  const openAddEvent = (date = selectedDate || todayKey()) => {
    if (!canEditScheduler) return;
    const safeDate = typeof date === 'string' && date.length >= 10 ? date : selectedDate || todayKey();
    setAddingEventDefaultDate(safeDate);
    setSelectedDate(safeDate);
    setAddingEvent(true);
  };

  const openDuplicateEvent = (event) => {
    if (!canEditScheduler) return;
    if (!event) return;
    const duplicate = {
      ...event,
      id: `custom-${Date.now()}`,
      supabaseId: undefined,
      source: 'manual_app',
      status: 'Needs Photographers Assigned',
      photographers: [],
      assistants: [],
      arrivalTime: '',
      time: 'TBD',
      createdAt: null,
      updatedAt: null,
      duplicatedFromEventId: event.supabaseId || event.id || null,
      history: [stripInternalEventMeta(event.history || ''), `Duplicated from ${event.title || 'event'} on ${formatDate(todayKey())}.`].filter(Boolean).join('\n\n')
    };
    setDuplicatingEvent(duplicate);
    setSelected(null);
  };

  const selectedEventForDisplay = useMemo(() => {
    if (!selected) return null;
    const currentSchool = resolveCurrentSchoolForEvent(selected, schools);
    if (!currentSchool?.name || currentSchool.name === selected.canonicalSchool) return selected;
    // Read-only display correction: keep the event row untouched while showing the
    // current canonical School List name for an exact school_id link.
    return { ...selected, canonicalSchool: currentSchool.name };
  }, [selected, schools]);

  const openLinkedSchoolFromEvent = (schoolName, schoolId) => {
    const linkedEvent = { canonicalSchool: schoolName, schoolId };
    const currentSchool = resolveCurrentSchoolForEvent(linkedEvent, schools);
    setSelectedSchoolName(currentSchool?.name || schoolName);
    setActiveTab('School List');
    setSelected(null);
    scrollSchedulerPageToTop();
  };

  const queryFilteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allEvents;
    return allEvents.filter(event => event && [event.title, event.canonicalSchool, event.type, event.status, event.notes, event.history, ...getCurrentSchedulePhotographersForWholeEvent(event), ...getCurrentScheduleAssistantsForWholeEvent(event)].filter(Boolean).join('\n').toLowerCase().includes(q));
  }, [query, allEvents]);

  const normalizedCurrentUserRole = normalizePermissionRole(currentUserRole);
  const isAdminUser = normalizedCurrentUserRole === 'admin';
  const isAssistantUser = normalizedCurrentUserRole === 'assistant';
  const canEditScheduler = isAdminUser || normalizedCurrentUserRole === 'photographer';
  const visibleTabs = useMemo(() => tabs.filter(tab => {
    if (tab === 'Admin' || tab === 'Business Intelligence') return isAdminUser;
    if (tab === 'Team Members') return Boolean(authEmail) && !isAssistantUser;
    if (tab === 'Schedule Live!') return !isAssistantUser;
    return true;
  }), [authEmail, isAdminUser, isAssistantUser]);

  useEffect(() => {
    if ((!isAdminUser && ['Admin','Business Intelligence'].includes(activeTab)) || (!authEmail && activeTab === 'Team Members') || (isAssistantUser && ['Team Members', 'Schedule Live!'].includes(activeTab))) setActiveTab('Calendar View');
  }, [authEmail, isAdminUser, isAssistantUser, activeTab]);

  const overviewPeriodEvents = useMemo(() => {
    if (overviewMode === 'Month') return queryFilteredEvents.filter(event => event && monthKey(event.date) <= month && monthKey(event.endDate || event.date) >= month);
    if (overviewMode === 'Week') {
      const { start, end } = weekBounds(selectedDate);
      return queryFilteredEvents.filter(event => event && event.date <= end && (event.endDate || event.date) >= start);
    }
    return queryFilteredEvents.filter(event => isDateInEventRange(event, selectedDate));
  }, [queryFilteredEvents, overviewMode, month, selectedDate]);

  return (
    <main className="min-h-screen font-sans text-zinc-900">
      <style jsx global>{`
        @keyframes scheduleLiveLaunchShine {
          0% { box-shadow: 0 0 0 rgba(248,113,113,0.0), 0 12px 24px rgba(248,113,113,0.22); transform: translateY(0); }
          50% { box-shadow: 0 0 24px rgba(248,113,113,0.38), 0 16px 34px rgba(248,113,113,0.32); transform: translateY(-1px); }
          100% { box-shadow: 0 0 0 rgba(248,113,113,0.0), 0 12px 24px rgba(248,113,113,0.22); transform: translateY(0); }
        }
        .schedule-live-launch-button { animation: scheduleLiveLaunchShine 2.6s ease-in-out infinite; }
      `}</style>
      <Header query={query} setQuery={setQuery} activeTab={activeTab} setActiveTab={setActiveTab} visibleTabs={visibleTabs} />
      {initialLoading ? (
        <div className="mx-2 mt-2 flex items-center justify-center gap-2 rounded-2xl border border-[#AEBB9E] bg-white/90 px-4 py-2.5 text-center shadow-sm sm:mx-auto sm:mt-4 sm:max-w-xl sm:gap-4 sm:rounded-[1.75rem] sm:bg-gradient-to-br sm:from-white sm:via-[#F7F3EA] sm:to-[#DDE8D2]/55 sm:px-7 sm:py-5 sm:shadow-soft">
          <div className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-[#DDE8D2] border-t-zinc-900 sm:h-7 sm:w-7 sm:border-[3px]" />
          <div className="text-sm font-black tracking-tight text-zinc-950 sm:text-left">
            <div className="sm:text-lg">Please wait!</div>
            <div className="sm:mt-0.5 sm:text-sm sm:font-semibold sm:text-zinc-600">Scheduler is loading :)</div>
          </div>
        </div>
      ) : null}
      <div className={`scheduler-mobile-content ${activeTab === 'Overview' ? 'scheduler-mobile-content-overview' : ''} ${['Schedule Live!', 'The Board'].includes(activeTab) ? 'mx-auto w-full max-w-[1800px]' : 'mx-auto max-w-7xl'} space-y-3 sm:space-y-6 ${['Calendar View','Mobile View'].includes(activeTab) ? 'px-0 sm:px-6' : ['Schedule Live!', 'The Board'].includes(activeTab) ? 'px-1 sm:px-6' : 'px-2 sm:px-6'} ${activeTab === 'Overview' ? 'pb-36' : 'pb-28'} ${activeTab === 'Calendar View' ? 'pt-2' : 'pt-3'} sm:pb-6 sm:pt-6`}>
        <LoginRequiredNotice />
        <GlobalSearchResults
          query={query}
          schools={schools}
          events={allEvents}
          onSelectEvent={(event) => { setSelected(event); setQuery(''); }}
          onSelectSchool={(schoolName) => {
            setSelectedSchoolName(schoolName);
            setActiveTab('School List');
            setQuery('');
            scrollSchedulerPageToTop();
          }}
        />
        {activeTab === 'Overview' && !query.trim() ? <OperationalSummary events={allEvents} onClickEvent={setSelected} rolloutCapacityOverrides={rolloutCapacityOverrides} /> : null}
        <section className={activeTab === 'Schedule Live!' ? 'rounded-none border-0 bg-transparent p-0 shadow-none' : `rounded-[2rem] border border-zinc-200/80 bg-white/35 ${['Calendar View','Mobile View'].includes(activeTab) ? 'p-0 sm:p-4' : 'p-2 sm:p-4'} shadow-soft ${activeTab === 'Calendar View' ? 'max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:shadow-none' : ''}`}>
          {activeTab === 'Overview' && !query.trim() && <>
            {canEditScheduler ? (
              <div className="mb-4 rounded-[1.75rem] border border-red-200 bg-gradient-to-r from-red-100 via-white to-white p-4 shadow-soft">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-xs font-black uppercase tracking-[0.2em] text-red-600"><span className="animate-pulse">🔴</span> Schedule Live!</div>
                    <div className="mt-1 text-lg font-black text-zinc-950">Open the live scheduling draft room</div>
                    <div className="mt-1 text-sm font-semibold text-zinc-600">Assign photographers week by week with live rollout counts, host control, Shelve, and commentary.</div>
                  </div>
                  <button type="button" onClick={() => setActiveTab('Schedule Live!')} className="schedule-live-launch-button inline-flex items-center justify-center gap-2 rounded-2xl border border-red-200 bg-white px-9 py-4 text-base font-black uppercase tracking-wide text-zinc-950 shadow-lg shadow-red-200/60 transition hover:-translate-y-0.5 hover:scale-[1.02] hover:bg-red-50 active:translate-y-0">✨ Launch Schedule Live!</button>
                </div>
              </div>
            ) : null}
            <OverviewControls viewMode={overviewMode} setViewMode={setOverviewMode} month={month} setMonth={setMonth} selectedDate={selectedDate} setSelectedDate={setSelectedDate} />
            <PlanningBoard events={overviewPeriodEvents} onClick={setSelected} onAddEvent={() => openAddEvent(selectedDate)} onQuickAssign={(event, mode) => setQuickAssignment({ event, mode })} canEdit={canEditScheduler} />
            <div className="pt-6">
              <RecentlyAddedEventsModule events={allEvents} onClick={setSelected} />
            </div>
            <div className="pt-3">
              <RecentlyModifiedEventsModule events={allEvents} onClick={setSelected} />
            </div>
            <div className="pt-3">
              <RemovedEventsModule events={removedEvents} onRestore={handleRestoreEvent} onPermanentDelete={handlePermanentDeleteEvent} canRestore={isAdminUser} canPermanentDelete={isAdminUser} />
            </div>
          </>}
          {activeTab === 'Schedule Live!' && !isAssistantUser && <ScheduleLiveView events={allEvents} photographers={photographers} assistants={assistants} onClickEvent={setSelected} onSchedule={handleScheduleEvent} onAddEvent={openAddEvent} authEmail={authEmail} isAdminUser={isAdminUser} canEdit={canEditScheduler} reloadEvents={loadEventsFromSupabase} rolloutCapacityOverrides={rolloutCapacityOverrides} />}
          {activeTab === 'Calendar View' && (scheduleSnapshotPending ? (
            initialLoading && !scheduleSnapshotFailed ? (
              <div className="min-h-[420px]" aria-hidden="true" />
            ) : (
              <div className="flex min-h-[420px] items-center justify-center rounded-[1.75rem] border border-zinc-200 bg-white/75 p-8 text-center shadow-sm">
                <div className="max-w-xl">
                  {!scheduleSnapshotFailed ? <div className="mx-auto h-8 w-8 animate-spin rounded-full border-[3px] border-[#DDE8D2] border-t-zinc-900" /> : null}
                  <div className="mt-3 text-base font-black text-zinc-950">{scheduleSnapshotFailed ? 'The schedule did not finish loading.' : 'Loading the complete schedule…'}</div>
                  <div className="mt-1 text-sm font-semibold text-zinc-500">{scheduleSnapshotFailed ? eventsLoadError : 'Scheduler is loading the shared event snapshot without displaying a partial calendar.'}</div>
                  {scheduleSnapshotFailed ? <button type="button" onClick={loadEventsFromSupabase} disabled={eventsRefreshing} className="mt-4 rounded-2xl border border-zinc-300 bg-white px-4 py-2 text-sm font-black text-zinc-900 shadow-sm hover:bg-zinc-50 disabled:opacity-50">{eventsRefreshing ? 'Retrying…' : 'Retry Schedule Load'}</button> : null}
                </div>
              </div>
            )
          ) : <>
            <CalendarView viewMode={calendarMode} setViewMode={setCalendarMode} events={queryFilteredEvents} month={month} setMonth={setMonth} selectedDate={selectedDate} setSelectedDate={setSelectedDate} onClick={setSelected} onAddEvent={openAddEvent} canEdit={canEditScheduler} rolloutCapacityOverrides={rolloutCapacityOverrides} />
            <div className="mt-4 flex flex-col gap-2 rounded-3xl border border-[#AEBB9E] bg-[#DDE8D2]/40 p-3 text-sm text-zinc-700 shadow-sm sm:flex-row sm:items-center sm:justify-between">
              <div>{eventsRefreshing ? 'Refreshing in the background — the last complete schedule stays visible until the new snapshot is ready.' : (eventsMessage || 'Refresh the shared calendar data from Supabase when needed.')}</div>
              <button type="button" onClick={loadEventsFromSupabase} disabled={eventsRefreshing} className="rounded-2xl border border-[#AEBB9E] bg-white/80 px-3 py-2 text-xs font-semibold text-zinc-900 shadow-sm transition hover:bg-white disabled:opacity-50">{eventsRefreshing ? 'Refreshing…' : 'Reload Supabase Events'}</button>
            </div>
          </>)}
          {activeTab === 'Mobile View' && <MobileView events={queryFilteredEvents} photographers={photographers} assistants={assistants} selectedDate={selectedDate} setSelectedDate={setSelectedDate} onClick={setSelected} />}
          {activeTab === 'Carrie View' && <CarrieView query={query} onClickEvent={setSelected} photographers={photographers} assistants={assistants} events={allEvents} onSchedule={handleScheduleEvent} schoolsList={schools} setSchools={setSchools} onSchoolAdded={(schoolName) => { setSelectedSchoolName(schoolName); setActiveTab('School List'); }} canEdit={canEditScheduler} rolloutCapacityOverrides={rolloutCapacityOverrides} />}
          {activeTab === 'The Board' && (scheduleSnapshotPending ? (
            <div className="flex min-h-[420px] items-center justify-center rounded-[1.75rem] border border-zinc-200 bg-white/75 p-8 text-center shadow-sm">
              <div className="max-w-xl">
                {!scheduleSnapshotFailed ? <div className="mx-auto h-8 w-8 animate-spin rounded-full border-[3px] border-[#DDE8D2] border-t-zinc-900" /> : null}
                <div className="mt-3 text-base font-black text-zinc-950">{scheduleSnapshotFailed ? 'The schedule did not finish loading.' : 'Loading the complete schedule for The Board…'}</div>
                <div className="mt-1 text-sm font-semibold text-zinc-500">{scheduleSnapshotFailed ? eventsLoadError : 'Board tiles will appear only after the current shared event snapshot is ready.'}</div>
                {scheduleSnapshotFailed ? <button type="button" onClick={loadEventsFromSupabase} disabled={eventsRefreshing} className="mt-4 rounded-2xl border border-zinc-300 bg-white px-4 py-2 text-sm font-black text-zinc-900 shadow-sm hover:bg-zinc-50 disabled:opacity-50">{eventsRefreshing ? 'Retrying…' : 'Retry Schedule Load'}</button> : null}
              </div>
            </div>
          ) : <PostProductionBoard events={allEvents} authEmail={authEmail} canEdit={canEditScheduler} isAdmin={isAdminUser} onViewEvent={setSelected} />)}
          {activeTab === 'School List' && <SchoolPages query={query} onClickEvent={setSelected} events={allEvents} selectedName={selectedSchoolName} setSelectedName={setSelectedSchoolName} schools={schools} setSchools={setSchools} reloadSchools={loadSchoolsFromSupabase} schoolsMessage={schoolsMessage} authEmail={authEmail} photographers={photographers} canEditSchools={canEditScheduler} canMergeSchools={isAdminUser} canEditAcquisitions={canEditScheduler} canRemoveAcquisitions={isAdminUser} />}
          {activeTab === 'Team Members' && authEmail && !isAssistantUser && <TeamMembers photographers={photographers} assistants={assistants} staffMembers={staffMembers} setPhotographers={setPhotographers} setAssistants={setAssistants} reloadTeamMembers={loadTeamMembersFromSupabase} teamMembersMessage={teamMembersMessage} />}
          {activeTab === 'Business Intelligence' && isAdminUser && <BusinessIntelligence key={authEmail} events={allEvents} schools={schools} />}
          {activeTab === 'Admin' && isAdminUser && <AdminPage events={allEvents} schools={schools} photographers={photographers} assistants={assistants} staffMembers={staffMembers} eventsMessage={eventsMessage} schoolsMessage={schoolsMessage} reloadEvents={loadEventsFromSupabase} reloadSchools={loadSchoolsFromSupabase} reloadTeamMembers={loadTeamMembersFromSupabase} authEmail={authEmail} rolloutCapacityOverrides={rolloutCapacityOverrides} setRolloutCapacityOverrides={setRolloutCapacityOverrides} />}
        </section>
        <section className="hidden gap-4 md:grid md:grid-cols-3">
          <div className="rounded-3xl border border-zinc-200 bg-white/60 p-4"><h3 className="font-semibold">Photographers</h3><p className="mt-2 text-sm text-zinc-600">{photographers.join(', ')}</p></div>
          <div className="rounded-3xl border border-zinc-200 bg-white/60 p-4"><h3 className="font-semibold">Assistants</h3><p className="mt-2 text-sm text-zinc-600">{assistants.join(', ')}</p></div>
          <div className="rounded-3xl border border-zinc-200 bg-white/60 p-4"><h3 className="font-semibold">Rule</h3><p className="mt-2 text-sm text-zinc-600">Humans make scheduling decisions. This app supports reference, visibility, and notes — not automation.</p></div>
        </section>
      </div>
      <MobileBottomNav activeTab={activeTab} setActiveTab={setActiveTab} visibleTabs={visibleTabs} />
      {canEditScheduler && addingEvent && <AddEventModal photographers={photographers} assistants={assistants} events={allEvents} schools={schools} onClose={() => setAddingEvent(false)} onSave={handleScheduleEvent} defaultDate={addingEventDefaultDate} sourceLabel={activeTab} authEmail={authEmail} canEditNotes={isAdminUser} />}
      {canEditScheduler && quickAssignment && <QuickAssignmentModal event={quickAssignment.event} mode={quickAssignment.mode} photographers={photographers} assistants={assistants} onClose={() => setQuickAssignment(null)} onSave={handleQuickAssignmentSave} />}
      <Drawer event={selectedEventForDisplay} onClose={() => setSelected(null)} onEditEvent={(event) => { if (!canEditScheduler) return; setEditingEvent(event); setSelected(null); }} onDuplicateEvent={openDuplicateEvent} onRemoveEvent={handleRemoveEvent} onSavePictureDayNotes={async (event, patch = {}) => { const saved = await handleScheduleEvent({ ...event, ...patch }, event, { preserveSavedTimes: true }); if (saved) setSelected(saved); return saved; }} authEmail={authEmail} canRemove={isAdminUser} canEdit={canEditScheduler} canEditNotes={isAdminUser} onViewSchool={openLinkedSchoolFromEvent} />
      {canEditScheduler && editingEvent && <AddEventModal photographers={photographers} assistants={assistants} events={allEvents} schools={schools} onClose={() => setEditingEvent(null)} onSave={async (event) => { const saved = await handleScheduleEvent(event); if (saved) setSelected(saved); return saved; }} defaultDate={editingEvent.date || selectedDate} sourceLabel="Edit Event" initialEvent={editingEvent} authEmail={authEmail} canEditNotes={isAdminUser} />}
      {canEditScheduler && duplicatingEvent && <AddEventModal photographers={photographers} assistants={assistants} events={allEvents} schools={schools} onClose={() => setDuplicatingEvent(null)} onSave={async (event) => { const saved = await handleScheduleEvent(event); if (saved) setDuplicatingEvent(null); return saved; }} defaultDate={duplicatingEvent.date || selectedDate} sourceLabel="Duplicate Event" initialEvent={duplicatingEvent} authEmail={authEmail} canEditNotes={isAdminUser} />}
    </main>
  );
}

// Reuse the same current staffing resolution as Schedule Live. Send no school contacts or notes.
function BusinessIntelligence({events, schools}) {
  const frame = useRef(null);
  const publish = () => {
    const directory = schools.filter(s=>s.id && s.active!==false && !s.mergedInto).map(s=>({id:String(s.id),name:s.name,originalName:s.originalName}));
    const names = new Map(directory.map(s => [s.id,s.name]));
    // Legacy merges store the destination's original name. Only follow a unique active destination.
    const redirects = new Map();
    for (const source of schools.filter(s=>s.mergedInto)) {
      const target = String(source.mergedInto);
      const candidates = directory.filter(s=>s.id===target || s.originalName===target || s.name===target);
      if (candidates.length===1) redirects.set(String(source.id),candidates[0].id);
    }
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(new Date());
    const visits = events.filter(e => e.id && isRolloutEvent(e) && e.status !== SCHEDULE_LIVE_HOLD_STATUS &&
      e.type !== 'Rain Date' && !/\b(cancelled|canceled|hold|postponed)\b/i.test([e.title,e.status].join(' ')))
      .map(e => {
        const schoolId = redirects.get(String(e.schoolId)) || String(e.schoolId || '');
        return {id:String(e.id), schoolId, school:names.get(schoolId)||(!schoolId ? e.canonicalSchool : "")||"", title:e.title, type:e.type,
        days:getEventDateKeys(e).filter(date=>date<=today).map(date=>({date,crew:getScheduleLivePhotographersForDate(e,date)}))
      };}).filter(v=>v.days.length);
    frame.current?.contentWindow?.postMessage({type:'gpbi-staffing',visits,directory},location.origin);
  };
  useEffect(()=>{publish()},[events,schools]);
  useEffect(()=>{
    function checkNavigation(event) {
      if (!event.target.closest('button,a')) return;
      if (frame.current?.contentWindow?.gpbiPending?.() && !window.confirm('GPBI has unsaved changes or an active refresh. Leave anyway?')) {
        event.stopPropagation();
        event.preventDefault();
      }
    }
    document.addEventListener('click',checkNavigation,true);
    return ()=>document.removeEventListener('click',checkNavigation,true);
  },[]);
  return <iframe ref={frame} onLoad={publish} title="Business Intelligence" src="/api/gpbi"
    className="block w-full rounded-3xl border-0" style={{height:'calc(100dvh - 195px)',minHeight:480}} />;
}
