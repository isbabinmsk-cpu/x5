// ============================================
// tariff-module.js — УПРАВЛЕНИЕ ТАРИФАМИ (v4.4)
// ============================================
// v4.4: Робастное открытие/закрытие #tariff-modal:
//   • перенос модалки в document.body (выход из transform/overflow-контекста настроек);
//   • копирование класса состояния (.active/.open/.show) с #tab-settings;
//   • стили через setProperty(...,'important') — обходят display:none!important в CSS;
//   • сбрасывается transform у внутреннего .fuel-modal (лист не остаётся за экраном).
// ============================================

(function () {
    'use strict';

    const SERVICES_WITH_ORDER_FIELDS = ['yandex', 'samokat', 'wildberries', 'custom'];
    const DEFAULT_TARIFF_VALUES = { pickup: 60, delivery: 81, km: 11, weight: 2, order: 150, km2: 8, hour: 0 };
    const STATE_CLASSES = ['active', 'open', 'show', 'visible', 'is-open'];
    const LOG = '[tariff]';

    let __tariffSaving = false;
    let __tariffDeleting = false;
    let __tariffsVersion = 0;
    let __loadInFlight = 0;

    function bumpVersion() { __tariffsVersion++; return __tariffsVersion; }

    if (typeof window.toggleSettingsSection !== 'function') {
        window.toggleSettingsSection = function (header) {
            const card = header && header.closest ? header.closest('.settings-card') : null;
            if (!card) return;
            const body = card.querySelector('.settings-card-body');
            const chevron = card.querySelector('.settings-chevron');
            if (!body) return;
            const isOpen = body.style.display !== 'none';
            body.style.display = isOpen ? 'none' : 'block';
            if (chevron) chevron.style.transform = isOpen ? 'rotate(-90deg)' : 'rotate(0deg)';
            card.classList.toggle('open', !isOpen);
        };
    }

    if (typeof window.DELIVERY_SERVICES === 'undefined') {
        window.DELIVERY_SERVICES = {
            x5: { id: 'x5', name: 'X5 Доставка', shortName: 'X5', icon: 'storefront-outline', color: '#ff6600' },
            yandex: { id: 'yandex', name: 'Яндекс Еда', shortName: 'Яндекс', icon: 'restaurant-outline', color: '#ffcc00' },
            deliveryClub: { id: 'deliveryClub', name: 'Delivery Club', shortName: 'DC', icon: 'bicycle-outline', color: '#00aaff' },
            samokat: { id: 'samokat', name: 'Самокат', shortName: 'Самокат', icon: 'bag-outline', color: '#ff3366' },
            ozon: { id: 'ozon', name: 'Ozon Fresh', shortName: 'Ozon', icon: 'cube-outline', color: '#005bff' },
            wildberries: { id: 'wildberries', name: 'Wildberries', shortName: 'WB', icon: 'bag-handle-outline', color: '#cb11ab' },
            custom: { id: 'custom', name: 'Другой сервис', shortName: 'Другое', icon: 'settings-outline', color: '#888888' }
        };
    }

    function showToast(msg) { if (typeof window.showToast === 'function') window.showToast(msg); else alert(msg); }
    function showAlert(msg) { if (typeof window.showIOSAlert === 'function') window.showIOSAlert(msg); else alert(msg); }
    function formatDateLocal(s) {
        if (typeof window.formatDate === 'function') return window.formatDate(s);
        if (!s) return '-';
        const d = new Date(s);
        return isNaN(d.getTime()) ? s : d.toLocaleDateString('ru-RU');
    }
    function hasFirebase() { return !!(window.currentUser && typeof db !== 'undefined'); }
    function firebaseCol() { return db.collection('users').doc(window.currentUser.uid).collection('tariffs'); }
    function genLocalId() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }
    function isLikelyFirebaseId(id) { return !!(id && typeof id === 'string' && /^[A-Za-z0-9]{20}$/.test(id)); }
    function normalizeTariff(t) {
        if (!t) return t;
        return { ...t, date: typeof t.date === 'string' ? t.date.trim() : t.date, service: t.service || 'x5',
            pickup: parseFloat(t.pickup) || 0, delivery: parseFloat(t.delivery) || 0, km: parseFloat(t.km) || 0,
            weight: parseFloat(t.weight) || 0, order: parseFloat(t.order) || 0, hour: parseFloat(t.hour) || 0,
            updatedAt: t.updatedAt || Date.now() };
    }
    function setVal(id, v) { const el = document.getElementById(id); if (el) el.value = (v == null) ? '' : v; }

    function deduplicateModalElements() {
        ['tariff-modal', 'tariff-form', 'tariff-edit-id', 'tariff-modal-title', 'tariff-submit-label'].forEach(id => {
            const nodes = document.querySelectorAll('[id="' + id + '"]');
            if (nodes.length > 1) {
                console.warn(`${LOG} дубликат id="${id}" (${nodes.length} шт), удаляю лишние`);
                for (let i = 1; i < nodes.length; i++) nodes[i].parentNode.removeChild(nodes[i]);
            }
        });
    }

    function getTariffForDate(dateStr, service) {
        service = service || 'x5';
        const tariffs = window.tariffs || [];
        if (!tariffs.length) return null;
        const st = tariffs.filter(t => (t.service || 'x5') === service);
        if (!st.length) return null;
        const sorted = [...st].sort((a, b) => new Date(b.date) - new Date(a.date));
        if (!dateStr) return sorted[0];
        for (const t of sorted) if (t.date <= dateStr) return t;
        return null;
    }
    function getCurrentTariff() { return getTariffForDate(new Date().toISOString().split('T')[0]); }
    function getCurrentTariffForService(service) { return getTariffForDate(new Date().toISOString().split('T')[0], service || 'x5'); }
    function getTariffById(id) { return (window.tariffs || []).find(t => t.id === id) || null; }
    function getUniqueServices() { const s = new Set(); (window.tariffs || []).forEach(t => s.add(t.service || 'x5')); return Array.from(s); }
    function getTariffStats() {
        const tariffs = window.tariffs || [];
        const stats = { total: tariffs.length, byService: {}, dateRange: { min: null, max: null }, lastUpdated: 0 };
        tariffs.forEach(t => {
            const svc = t.service || 'x5';
            stats.byService[svc] = (stats.byService[svc] || 0) + 1;
            if (!stats.dateRange.min || t.date < stats.dateRange.min) stats.dateRange.min = t.date;
            if (!stats.dateRange.max || t.date > stats.dateRange.max) stats.dateRange.max = t.date;
            if ((t.updatedAt || 0) > stats.lastUpdated) stats.lastUpdated = t.updatedAt;
        });
        return stats;
    }
    function getTariffsByService(service) { return (window.tariffs || []).filter(t => (t.service || 'x5') === (service || 'x5')); }

    async function loadTariffsFromFirebase() {
        if (!hasFirebase()) return false;
        const v = __tariffsVersion, loadId = ++__loadInFlight;
        try {
            const snap = await firebaseCol().orderBy('date', 'asc').get();
            if (__tariffsVersion !== v || loadId !== __loadInFlight) return false;
            window.tariffs = snap.docs.map(d => normalizeTariff({ id: d.id, ...d.data() }));
            bumpVersion(); deduplicateTariffs();
            if (typeof window.saveData === 'function') window.saveData();
            renderTariffs(); updateTariffDisplay();
            return true;
        } catch (e) { console.error(`${LOG} ошибка загрузки из Firebase:`, e); return false; }
    }

    function migrateOldTariffs() {
        const tariffs = window.tariffs || [];
        let migrated = false;
        window.tariffs = tariffs.map(t => { if (!t.service) { t.service = 'x5'; migrated = true; } return normalizeTariff(t); });
        if (migrated) { bumpVersion(); if (typeof window.saveData === 'function') window.saveData(); }
    }

    function deduplicateTariffs() {
        const tariffs = window.tariffs || [];
        const seen = new Map(); const removedIds = [];
        tariffs.forEach(t => {
            const key = `${t.date}|${t.service || 'x5'}`;
            const ex = seen.get(key);
            if (!ex) seen.set(key, t);
            else if ((t.updatedAt || 0) > (ex.updatedAt || 0)) { removedIds.push(ex.id); seen.set(key, t); }
            else removedIds.push(t.id);
        });
        if (removedIds.length) {
            window.tariffs = Array.from(seen.values()).sort((a, b) => new Date(a.date) - new Date(b.date));
            bumpVersion(); if (typeof window.saveData === 'function') window.saveData();
        }
        return { removed: removedIds.length, removedIds };
    }

    async function cleanFirebaseTariffs() {
        if (!hasFirebase()) return 0;
        try {
            const snap = await firebaseCol().get();
            const seen = new Map(); const toDelete = [];
            snap.docs.forEach(doc => {
                const data = doc.data(); const key = `${data.date}|${data.service || 'x5'}`;
                if (seen.has(key)) {
                    const ex = seen.get(key);
                    if ((data.updatedAt || 0) > (ex.data.updatedAt || 0)) { toDelete.push(ex.doc); seen.set(key, { doc, data }); }
                    else toDelete.push(doc);
                } else seen.set(key, { doc, data });
            });
            if (toDelete.length) { const b = db.batch(); toDelete.forEach(d => b.delete(d.ref)); await b.commit(); }
            return toDelete.length;
        } catch (e) { console.error(`${LOG} cleanFirebaseTariffs:`, e); return 0; }
    }

    async function migrateBadFirebaseIds() {
        if (!hasFirebase()) return 0;
        try {
            const col = firebaseCol(); const snap = await col.get(); let migrated = 0;
            for (const doc of snap.docs) {
                if (isLikelyFirebaseId(doc.id)) continue;
                const payload = { ...doc.data() }; delete payload.id;
                await col.add(payload); await doc.ref.delete(); migrated++;
            }
            return migrated;
        } catch (e) { console.error(`${LOG} migrateBadFirebaseIds:`, e); return 0; }
    }

    async function repairTariffsSync() {
        if (!hasFirebase()) { showAlert('❌ Войдите в аккаунт для синхронизации'); return; }
        if (!confirm('⚠️ Запустить полную починку тарифов?')) return;
        showToast('🔧 Починка тарифов...');
        const badIds = await migrateBadFirebaseIds();
        const dupes = await cleanFirebaseTariffs();
        const ok = await loadTariffsFromFirebase();
        renderTariffs(); updateTariffDisplay();
        showAlert(ok ? `✅ Починка завершена\nМигрировано id: ${badIds}\nУдалено дубликатов: ${dupes}\nЗагружено тарифов: ${(window.tariffs || []).length}`
                     : '⚠️ Починка выполнена, но перезагрузка из Firebase не удалась.');
    }

    function onTariffServiceChange() {
        const sel = document.getElementById('tariff-service'); if (!sel) return;
        const x5 = document.getElementById('tariff-fields-x5');
        const ord = document.getElementById('tariff-fields-order');
        if (!x5 || !ord) return;
        if (SERVICES_WITH_ORDER_FIELDS.includes(sel.value)) { x5.style.display = 'none'; ord.style.display = 'block'; }
        else { x5.style.display = 'block'; ord.style.display = 'none'; }
    }

    function setTariffSubmitMode(mode) {
        const label = document.getElementById('tariff-submit-label');
        if (label) label.textContent = (mode === 'edit') ? 'Сохранить изменения' : 'Добавить тариф';
        const btn = document.querySelector('#tariff-form button[type="submit"]');
        if (btn) { btn.classList.toggle('btn-warning', mode === 'edit'); btn.classList.toggle('btn-success', mode !== 'edit'); }
    }

    // ============ ⭐ v4.4: РОБАСТНОЕ ОТКРЫТИЕ ============
    function forceShow(el, show) {
        if (!el) return;
        const sheet = el.querySelector('.fuel-modal');
        if (show) {
            el.style.setProperty('display', 'flex', 'important');
            el.style.setProperty('opacity', '1', 'important');
            el.style.setProperty('visibility', 'visible', 'important');
            el.style.setProperty('pointer-events', 'auto', 'important');
            el.style.setProperty('z-index', '11000', 'important');
            if (sheet) {
                sheet.style.setProperty('transform', 'none', 'important');
                sheet.style.setProperty('opacity', '1', 'important');
            }
        } else {
            el.style.setProperty('display', 'none', 'important');
            el.style.removeProperty('opacity'); el.style.removeProperty('visibility');
            if (sheet) sheet.style.removeProperty('transform');
        }
    }

    function openTariffModal() {
        deduplicateModalElements();
        let modal = document.getElementById('tariff-modal');
        if (!modal) { console.error(`${LOG} #tariff-modal нет в DOM`); showAlert('Не найдено окно тарифа (#tariff-modal) в HTML'); return; }

        // ⭐ 1. Выносим в <body>, чтобы выйти из transform/overflow-контекста настроек
        if (modal.parentElement !== document.body) {
            document.body.appendChild(modal);
            console.log(`${LOG} #tariff-modal перенесён в <body>`);
        }

        // ⭐ 2. Сброс формы + дефолты
        const form = document.getElementById('tariff-form');
        if (form && typeof form.reset === 'function') form.reset();
        const editIdEl = document.getElementById('tariff-edit-id'); if (editIdEl) editIdEl.value = '';
        setVal('tariff-date', new Date().toISOString().split('T')[0]);
        setVal('tariff-pickup', DEFAULT_TARIFF_VALUES.pickup); setVal('tariff-delivery', DEFAULT_TARIFF_VALUES.delivery);
        setVal('tariff-km', DEFAULT_TARIFF_VALUES.km); setVal('tariff-weight', DEFAULT_TARIFF_VALUES.weight);
        setVal('tariff-order', DEFAULT_TARIFF_VALUES.order); setVal('tariff-km-2', DEFAULT_TARIFF_VALUES.km2);
        setVal('tariff-hour', DEFAULT_TARIFF_VALUES.hour);
        const svc = document.getElementById('tariff-service'); if (svc) svc.value = 'x5';
        onTariffServiceChange();

        const title = document.getElementById('tariff-modal-title'); if (title) title.textContent = 'Новый тариф';
        setTariffSubmitMode('add');

        // ⭐ 3. Копируем классы состояния с открытой модалки настроек (тот же механизм, что у приложения)
        const settings = document.getElementById('tab-settings');
        STATE_CLASSES.forEach(c => {
            if (settings && settings.classList.contains(c)) modal.classList.add(c);
        });
        if (!modal.classList.contains('active') && !modal.classList.contains('open') && !modal.classList.contains('show')) {
            modal.classList.add('active');
        }

        // ⭐ 4. Если есть глобальный openModal приложения — используем его тоже
        if (typeof window.openModal === 'function') { try { window.openModal('tariff-modal'); } catch (e) {} }

        // ⭐ 5. Принудительные inline-стили с !important (обходят display:none!important в CSS)
        forceShow(modal, true);
        console.log(`${LOG} модалка открыта (v4.4, classes=${modal.className})`);
    }

    function closeTariffModal() {
        const modal = document.getElementById('tariff-modal');
        if (!modal) return;
        STATE_CLASSES.forEach(c => modal.classList.remove(c));
        if (typeof window.closeModal === 'function') { try { window.closeModal('tariff-modal'); } catch (e) {} }
        forceShow(modal, false);
        const editIdEl = document.getElementById('tariff-edit-id'); if (editIdEl) editIdEl.value = '';
        setTariffSubmitMode('add');
    }

    function cancelEditTariff() { closeTariffModal(); }

    function editTariff(id) {
        const t = getTariffById(id);
        if (!t) { showToast('❌ Тариф не найден'); return; }

        openTariffModal(); // сброс + открытие

        const svc = document.getElementById('tariff-service'); if (svc) svc.value = t.service || 'x5';
        onTariffServiceChange();
        setVal('tariff-date', t.date);
        if (SERVICES_WITH_ORDER_FIELDS.includes(t.service || 'x5')) {
            setVal('tariff-order', t.order || 0); setVal('tariff-km-2', t.km || 0); setVal('tariff-hour', t.hour || 0);
        } else {
            setVal('tariff-pickup', t.pickup || 0); setVal('tariff-delivery', t.delivery || 0);
            setVal('tariff-km', t.km || 0); setVal('tariff-weight', t.weight || 0);
        }
        const editIdEl = document.getElementById('tariff-edit-id'); if (editIdEl) editIdEl.value = t.id;
        setTariffSubmitMode('edit');
        const title = document.getElementById('tariff-modal-title'); if (title) title.textContent = 'Редактирование тарифа';
    }

    async function saveTariff(e) {
        if (__tariffSaving) { if (e) e.preventDefault(); return false; }
        __tariffSaving = true;
        try {
            if (e) e.preventDefault();
            const editIdEl = document.getElementById('tariff-edit-id');
            const isEditing = !!(editIdEl && editIdEl.value);
            const service = document.getElementById('tariff-service')?.value || 'x5';
            const dateVal = document.getElementById('tariff-date')?.value || '';
            if (!dateVal) { showToast('❌ Укажите дату тарифа'); return false; }

            const orderBlockVisible = document.getElementById('tariff-fields-order')?.style.display !== 'none';
            let pickup = 0, delivery = 0, km = 0, weight = 0, order = 0, hour = 0;
            if (orderBlockVisible) {
                order = parseFloat(document.getElementById('tariff-order')?.value) || 0;
                km = parseFloat(document.getElementById('tariff-km-2')?.value) || 0;
                hour = parseFloat(document.getElementById('tariff-hour')?.value) || 0;
            } else {
                pickup = parseFloat(document.getElementById('tariff-pickup')?.value) || 0;
                delivery = parseFloat(document.getElementById('tariff-delivery')?.value) || 0;
                km = parseFloat(document.getElementById('tariff-km')?.value) || 0;
                weight = parseFloat(document.getElementById('tariff-weight')?.value) || 0;
            }

            const tariffs = window.tariffs || [];
            let idx = isEditing ? tariffs.findIndex(t => t.id === editIdEl.value)
                                : tariffs.findIndex(t => t.date === dateVal && (t.service || 'x5') === service);
            const existing = idx >= 0 ? tariffs[idx] : null;
            const existingIdIsFirebase = existing ? isLikelyFirebaseId(existing.id) : false;

            const tariff = normalizeTariff({
                id: isEditing ? editIdEl.value : (existing ? existing.id : genLocalId()),
                date: dateVal, service, pickup, delivery, km, weight, order, hour, updatedAt: Date.now()
            });

            if (hasFirebase()) {
                try {
                    const payload = { ...tariff }; delete payload.id;
                    const col = firebaseCol();
                    if (existing && existingIdIsFirebase) {
                        await col.doc(existing.id).set(payload);
                    } else {
                        const ref = await col.add(payload); tariff.id = ref.id;
                        if (existing && !existingIdIsFirebase) {
                            try {
                                const snap = await col.where('date', '==', existing.date).get();
                                const stale = snap.docs.filter(d => (d.data().service || 'x5') === (existing.service || 'x5') && d.id !== ref.id);
                                if (stale.length) { const b = db.batch(); stale.forEach(d => b.delete(d.ref)); await b.commit(); }
                            } catch (e) { console.warn(`${LOG} не удалось подчистить старый док-т:`, e); }
                        }
                    }
                    if (typeof window.remindersMarkAsSynced === 'function') window.remindersMarkAsSynced();
                } catch (error) { console.error(`${LOG} Firebase недоступен:`, error); showToast('⚠️ Сохранено локально (нет связи)'); }
            }

            if (idx >= 0) tariffs[idx] = tariff; else tariffs.push(tariff);
            tariffs.sort((a, b) => new Date(a.date) - new Date(b.date));
            window.tariffs = tariffs; bumpVersion();
            if (typeof window.saveData === 'function') window.saveData();
            showToast(isEditing ? '✅ Тариф обновлён!' : '✅ Тариф сохранён!');
            closeTariffModal();
            renderTariffs(); updateTariffDisplay();
            return true;
        } finally { __tariffSaving = false; }
    }

    async function deleteTariff(id) {
        if (__tariffDeleting) return false;
        __tariffDeleting = true;
        try {
            const tariffs = window.tariffs || [];
            if (tariffs.length <= 1) { showAlert('❌ Нельзя удалить последний тариф!'); return false; }
            const target = tariffs.find(t => t.id === id); if (!target) return false;
            if (!confirm('Удалить этот тариф?')) return false;
            if (hasFirebase()) {
                try {
                    const col = firebaseCol(); let deletedInCloud = false;
                    if (isLikelyFirebaseId(target.id)) {
                        const docRef = col.doc(target.id); const snap = await docRef.get();
                        if (snap.exists) { await docRef.delete(); deletedInCloud = true; }
                    }
                    if (!deletedInCloud) {
                        const qsnap = await col.where('date', '==', target.date).get();
                        const matches = qsnap.docs.filter(d => (d.data().service || 'x5') === (target.service || 'x5'));
                        if (matches.length) { const b = db.batch(); matches.forEach(d => b.delete(d.ref)); await b.commit(); deletedInCloud = true; }
                    }
                    if (typeof window.remindersMarkAsSynced === 'function') window.remindersMarkAsSynced();
                } catch (error) { console.error(`${LOG} ошибка удаления из Firebase:`, error); showToast('❌ Не удалось удалить из облака.'); return false; }
            }
            window.tariffs = tariffs.filter(t => t.id !== id); bumpVersion();
            renderTariffs(); updateTariffDisplay();
            if (typeof window.saveData === 'function') window.saveData();
            showToast('🗑️ Тариф удалён'); return true;
        } finally { __tariffDeleting = false; }
    }

    function recalculateAllTariffs() {
        const records = window.records || [];
        if (records.length === 0) { showAlert('⚠️ Нет записей для пересчёта'); return; }
        if (!confirm('⚠️ Пересчитать ВСЕ записи по актуальным тарифам на их даты?')) return;
        let changedCount = 0, skippedCount = 0, noTariffCount = 0; const toUpdate = [];
        window.records = records.map(r => {
            const service = r.service || 'x5'; const t = getTariffForDate(r.date, service);
            if (!t) { noTariffCount++; return r; }
            const me = r.manualEdits || [];
            const calc = (qtyField, tariffKey, payField) => {
                if (me.includes(payField)) return r[payField];
                const qty = parseFloat(r[qtyField]) || 0, rate = parseFloat(t[tariffKey]) || 0;
                return qty > 0 ? Math.round(qty * rate * 100) / 100 : 0;
            };
            const p1 = calc('ordersPickup', 'pickup', 'payPickup'), p2 = calc('ordersDelivery', 'delivery', 'payDelivery'),
                  p3 = calc('distance', 'km', 'payDistance'), p4 = calc('weight', 'weight', 'payWeight'),
                  p5 = calc('ordersCount', 'order', 'payOrders'), p6 = calc('hours', 'hour', 'payHours');
            const changed = p1 !== r.payPickup || p2 !== r.payDelivery || p3 !== r.payDistance || p4 !== r.payWeight || p5 !== r.payOrders || p6 !== r.payHours;
            if (changed) {
                changedCount++;
                const base = { ...r, payPickup: p1, payDelivery: p2, payDistance: p3, payWeight: p4, payOrders: p5, payHours: p6 };
                const updated = typeof window.normalizeRecord === 'function' ? window.normalizeRecord(base) : base;
                toUpdate.push(updated); return updated;
            }
            skippedCount++; return r;
        });
        if (typeof window.saveData === 'function') window.saveData();
        if (hasFirebase() && toUpdate.length > 0 && typeof window.saveRecordsBatchToFirebase === 'function') window.saveRecordsBatchToFirebase(toUpdate);
        if (typeof window.renderTable === 'function') window.renderTable();
        if (typeof window.updateAnalytics === 'function') window.updateAnalytics();
        const manualSkipped = window.records.filter(r => (r.manualEdits || []).length > 0).length;
        showAlert(`✅ Пересчитано: ${changedCount}\n⚠️ Без изменений: ${skippedCount}\n⚠️ Без тарифа: ${noTariffCount}\n⚠️ Ручные правки: ${manualSkipped}`);
    }

    function renderTariffs() {
        const list = document.getElementById('tariffs-list'); if (!list) return;
        const filterEl = document.getElementById('tariff-service-filter');
        const filterService = filterEl ? filterEl.value : 'all';
        list.innerHTML = '';
        const sorted = [...(window.tariffs || [])].sort((a, b) => new Date(b.date) - new Date(a.date));
        const currentBySvc = {}; getUniqueServices().forEach(s => { currentBySvc[s] = getCurrentTariffForService(s); });
        const filtered = filterService === 'all' ? sorted : sorted.filter(t => (t.service || 'x5') === filterService);
        if (!filtered.length) {
            list.innerHTML = '<div style="text-align:center;padding:20px;color:var(--ios-text-tertiary, #888);">Нет тарифов' + (filterService !== 'all' ? ' для выбранного сервиса' : '') + '</div>';
            return;
        }
        filtered.forEach(t => {
            const svcKey = t.service || 'x5';
            const svc = (window.DELIVERY_SERVICES && window.DELIVERY_SERVICES[svcKey]) || { shortName: 'X5', color: '#ff6600', icon: 'storefront-outline' };
            const cur = currentBySvc[svcKey]; const isCur = cur && cur.id === t.id;
            const div = document.createElement('div');
            div.className = 'tariff-item' + (isCur ? ' current' : '');
            div.style.cssText = 'background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 16px; margin-bottom: 12px;';
            const isActiveBadge = isCur ? `<span style="display:inline-flex; align-items:center; gap:4px; padding:3px 10px; border-radius:12px; font-size:11px; font-weight:600; background:rgba(255,255,255,0.08); color:var(--ios-text-secondary, #aaa); border:1px solid rgba(255,255,255,0.1); margin-left:8px;"><ion-icon name="checkmark-circle-outline" style="font-size:13px;"></ion-icon> действует</span>` : '';
            const values = [];
            if (t.pickup) values.push(`<span><ion-icon name="arrow-down-circle-outline" class="tariff-icon pickup-icon"></ion-icon> ${t.pickup} ₽/шт</span>`);
            if (t.delivery) values.push(`<span><ion-icon name="arrow-up-circle-outline" class="tariff-icon delivery-icon"></ion-icon> ${t.delivery} ₽/шт</span>`);
            if (t.order) values.push(`<span><ion-icon name="list-outline" class="tariff-icon"></ion-icon> ${t.order} ₽/заказ</span>`);
            if (t.km) values.push(`<span><ion-icon name="navigate-outline" class="tariff-icon km-icon"></ion-icon> ${t.km} ₽/км</span>`);
            if (t.weight) values.push(`<span><ion-icon name="scale-outline" class="tariff-icon weight-icon"></ion-icon> ${t.weight} ₽/кг</span>`);
            if (t.hour) values.push(`<span><ion-icon name="time-outline" class="tariff-icon"></ion-icon> ${t.hour} ₽/час</span>`);
            div.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:8px;">
                    <div class="tariff-service-badge" style="background:${svc.color}; color:#fff; padding:4px 10px; border-radius:8px; font-size:12px; font-weight:600; display:inline-flex; align-items:center; gap:6px;">
                        <ion-icon name="${svc.icon}" style="font-size:14px;"></ion-icon> ${svc.shortName}
                    </div>
                    <div class="tariff-date" style="font-size:14px; color:var(--ios-text-secondary, #ccc); display:flex; align-items:center;">
                        <ion-icon name="calendar-outline" style="font-size:16px; margin-right:6px; color:var(--ios-accent, #0a84ff);"></ion-icon>
                        ${formatDateLocal(t.date)} ${isActiveBadge}
                    </div>
                </div>
                <div class="tariff-values" style="display:flex; flex-wrap:wrap; gap:12px; margin:12px 0; font-size:13px; color:var(--ios-text-secondary, #bbb);">${values.join('')}</div>
                <div class="tariff-actions" style="display:flex; gap:10px; margin-top:12px;">
                    <button class="btn btn-edit" onclick="editTariff('${t.id}')" style="flex:1; background:#2c2c2e; color:#fff; border:1px solid #3a3a3c; border-radius:10px; padding:10px; display:flex; align-items:center; justify-content:center; gap:8px; cursor:pointer; font-size:14px; font-weight:500;">
                        <ion-icon name="create-outline" style="font-size:18px;"></ion-icon> Изменить
                    </button>
                    <button class="btn btn-danger" onclick="deleteTariff('${t.id}')" style="flex:0 0 44px; background:#3a1a1a; color:#ff453a; border:1px solid #5c2624; border-radius:10px; padding:10px; display:flex; align-items:center; justify-content:center; cursor:pointer;">
                        <ion-icon name="trash-outline" style="font-size:20px;"></ion-icon>
                    </button>
                </div>`;
            list.appendChild(div);
        });
    }

    function updateTariffDisplay() {
        const dateEl = document.getElementById('date'); const display = document.getElementById('tariff-date-display');
        if (!dateEl || !display) return;
        const dateVal = dateEl.value; display.textContent = dateVal || 'сегодня';
        const service = (typeof window.currentDeliveryService !== 'undefined') ? window.currentDeliveryService : 'x5';
        const t = getTariffForDate(dateVal, service);
        const setEl = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        if (!t) {
            display.textContent = 'Нет тарифа'; display.style.color = 'var(--ios-text-tertiary, #888)';
            setEl('t-pickup', '—'); setEl('t-delivery', '—'); setEl('t-km', '—'); setEl('t-weight', '—'); setEl('t-order', '—'); setEl('t-hour', '—');
            return;
        }
        display.style.color = '';
        setEl('t-pickup', t.pickup ?? '—'); setEl('t-delivery', t.delivery ?? '—'); setEl('t-km', t.km ?? '—');
        setEl('t-weight', t.weight ?? '—'); setEl('t-order', t.order ?? '—'); setEl('t-hour', t.hour ?? '—');
    }

    function exportTariffs() {
        const data = JSON.stringify(window.tariffs || [], null, 2);
        const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url;
        a.download = `tariffs_backup_${new Date().toISOString().split('T')[0]}.json`; a.click();
        URL.revokeObjectURL(url); showToast('✅ Тарифы экспортированы');
    }

    function importTariffs(jsonString) {
        try {
            const imported = JSON.parse(jsonString);
            if (!Array.isArray(imported)) { showToast('❌ Неверный формат файла'); return false; }
            const current = window.tariffs || [];
            const keys = new Set(current.map(t => `${t.date}|${t.service || 'x5'}`));
            let added = 0;
            imported.map(t => normalizeTariff(t)).forEach(t => {
                const key = `${t.date}|${t.service || 'x5'}`;
                if (!keys.has(key)) { current.push(t); keys.add(key); added++; }
            });
            window.tariffs = current.sort((a, b) => new Date(a.date) - new Date(b.date));
            bumpVersion(); if (typeof window.saveData === 'function') window.saveData();
            deduplicateTariffs(); renderTariffs();
            showToast(`✅ Импортировано ${added} новых тарифов`); return true;
        } catch (e) { console.error(`${LOG} импорт:`, e); showToast('❌ Ошибка импорта тарифов'); return false; }
    }

    function bindFormHandlers() {
        const form = document.getElementById('tariff-form');
        if (form && !form.dataset.bound) { form.dataset.bound = '1'; form.addEventListener('submit', saveTariff); }
    }

    function init() {
        console.log(`${LOG} v4.4: init (robust modal)`);
        deduplicateModalElements();
        migrateOldTariffs();
        bindFormHandlers();
        if (document.getElementById('tariffs-list')) renderTariffs();
        updateTariffDisplay();
        const obs = new MutationObserver(() => { deduplicateModalElements(); bindFormHandlers(); });
        obs.observe(document.body, { childList: true, subtree: true });
        if (hasFirebase()) {
            (async () => {
                try {
                    const loaded = await loadTariffsFromFirebase();
                    if (loaded) { const cleaned = await cleanFirebaseTariffs(); if (cleaned > 0) await loadTariffsFromFirebase(); }
                } catch (e) { console.error(`${LOG} фоновая синхронизация:`, e); }
            })();
        }
        console.log(`${LOG}-check: openTariffModal=${typeof window.openTariffModal}, #tariff-modal=${!!document.getElementById('tariff-modal')}, #tariff-form=${!!document.getElementById('tariff-form')}`);
    }

    window.normalizeTariff = normalizeTariff; window.getTariffForDate = getTariffForDate;
    window.getCurrentTariff = getCurrentTariff; window.getCurrentTariffForService = getCurrentTariffForService;
    window.getTariffById = getTariffById; window.getUniqueServices = getUniqueServices;
    window.getTariffStats = getTariffStats; window.getTariffsByService = getTariffsByService;
    window.saveTariff = saveTariff; window.deleteTariff = deleteTariff;
    window.recalculateAllTariffs = recalculateAllTariffs; window.renderTariffs = renderTariffs;
    window.updateTariffDisplay = updateTariffDisplay; window.onTariffServiceChange = onTariffServiceChange;
    window.editTariff = editTariff; window.cancelEditTariff = cancelEditTariff;
    window.openTariffModal = openTariffModal; window.closeTariffModal = closeTariffModal;
    window.migrateOldTariffs = migrateOldTariffs; window.deduplicateTariffs = deduplicateTariffs;
    window.loadTariffsFromFirebase = loadTariffsFromFirebase; window.cleanFirebaseTariffs = cleanFirebaseTariffs;
    window.migrateBadFirebaseIds = migrateBadFirebaseIds; window.repairTariffsSync = repairTariffsSync;
    window.exportTariffs = exportTariffs; window.importTariffs = importTariffs;
    window.__renderTariffsFromModule = renderTariffs;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();