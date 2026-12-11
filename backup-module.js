// ============================================
// МОДУЛЬ БЭКАПА И ПОЛНОГО СБРОСА (backup-module.js v4.0)
// ============================================
// Ключевые изменения v4.0 (относительно v3.1):
//   • ⭐ BACKUP_KEYS: добавлен 'currentDeliveryService'
//   • ⭐ buildBackupStats: tariffsCount, servicesCount, servicesList
//   • ⭐ exportFullBackup: показывает тарифы и список сервисов
//   • ⭐ pushBackupToFirestore: коллекция чистится ВСЕГДА (даже пустой бэкап)
//   • ⭐ pushBackupToFirestore: для records/tariffs — новый auto-id
//     (защита от старых Date.now()/uuid id), для остальных — сохраняем id
//   • ⭐ restoreFromBackup: восстанавливает currentDeliveryService
//   • ⭐ _isResetting ставится раньше, снимается позже (2.5с)
// ============================================

const BACKUP_VERSION = '4.0';
const BACKUP_FILENAME_PREFIX = 'driver-journal-backup';

// 🔧 Все ключи localStorage (нормализованные)
const BACKUP_KEYS = [
    'driverRecords',
    'driverTariffs',
    'driverFuelLogs',
    'repair_records',
    'driverVehicles',
    'driverShifts',
    'currentVehicleId',
    'currentDeliveryService',   // ⭐ ДОБАВЛЕНО
    'scheduleSettings',
    'driverGoals',
    'driverProfileAvatar',
    'driverTheme',
    'appState',
    'historyViewMode'
];

// 🔧 Коллекции Firestore внутри users/{uid}/
const FIRESTORE_COLLECTIONS = [
    'records',
    'tariffs',
    'fuelLogs',
    'repair_records',
    'vehicles',
    'shifts'
];

// 🔧 Поля документа users/{uid}, которые удаляются при сбросе
const FIRESTORE_USER_FIELDS = ['avatar', 'goals', 'scheduleSettings'];

// 🔧 Коллекции, где id важно сохранять (связи между сущностями)
const PRESERVE_ID_COLLECTIONS = ['fuelLogs', 'repair_records', 'vehicles', 'shifts'];

// ============================================
// 🔧 РЕЗОЛВИНГ FIREBASE
// ============================================
function getFirebaseDb() {
    if (typeof window.db !== 'undefined' && window.db) return window.db;
    try { if (typeof db !== 'undefined' && db) return db; } catch (e) {}
    return null;
}

function getCurrentUser() {
    if (window.currentUser) return window.currentUser;
    try { if (typeof currentUser !== 'undefined' && currentUser) return currentUser; } catch (e) {}
    return null;
}

function getFirebaseFieldValueDelete() {
    if (window.firebase?.firestore?.FieldValue?.delete) return window.firebase.firestore.FieldValue.delete();
    try {
        if (typeof firebase !== 'undefined' && firebase.firestore?.FieldValue?.delete) {
            return firebase.firestore.FieldValue.delete();
        }
    } catch (e) {}
    return null;
}

function fmtMoney(n) {
    const v = Number(n) || 0;
    if (typeof window.formatMoney === 'function') return window.formatMoney(v);
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', minimumFractionDigits: 2 }).format(v);
}

function isLikelyFirebaseId(id) {
    if (!id || typeof id !== 'string') return false;
    return /^[A-Za-z0-9]{20}$/.test(id);
}

// ============================================
// 📦 СБОР ДАННЫХ ДЛЯ БЭКАПА
// ============================================
async function collectAllDataForBackup() {
    const data = {};

    // 1. Из localStorage
    BACKUP_KEYS.forEach(key => {
        const value = localStorage.getItem(key);
        if (value !== null) {
            try { data[key] = JSON.parse(value); }
            catch (e) { data[key] = value; }
        }
    });

    // 2. Из in-memory (приоритетнее, если данные только что изменились)
    const inMemoryMap = {
        driverRecords: window.records,
        driverTariffs: window.tariffs,
        driverFuelLogs: window.fuelLogs,
        repair_records: window.repairRecords,
        driverVehicles: window.vehicles,
        driverShifts: window.shifts,
        currentVehicleId: window.currentVehicleId,
        currentDeliveryService: (typeof window.currentDeliveryService !== 'undefined' ? window.currentDeliveryService : undefined),
    };

    Object.entries(inMemoryMap).forEach(([key, val]) => {
        if (val !== undefined && val !== null) {
            if (Array.isArray(val) ? val.length > 0 : true) {
                if (!data[key] || (Array.isArray(val) && val.length > (data[key]?.length || 0))) {
                    data[key] = val;
                }
            }
        }
    });

    // 3. Из Firestore (догружаем, если авторизован)
    const fbDb = getFirebaseDb();
    const user = getCurrentUser();
    if (fbDb && user) {
        try {
            const userRef = fbDb.collection('users').doc(user.uid);
            const colMap = {
                'records': 'driverRecords',
                'tariffs': 'driverTariffs',
                'fuelLogs': 'driverFuelLogs',
                'repair_records': 'repair_records',
                'vehicles': 'driverVehicles',
                'shifts': 'driverShifts',
            };

            for (const [colName, lsKey] of Object.entries(colMap)) {
                try {
                    const snap = await userRef.collection(colName).get();
                    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    if (docs.length > 0 && (!data[lsKey] || docs.length > (data[lsKey]?.length || 0))) {
                        data[lsKey] = docs;
                    }
                } catch (e) {
                    console.warn(`⚠️ ${colName}: ошибка чтения из Firestore`, e.code || e.message);
                }
            }

            const userDoc = await userRef.get();
            if (userDoc.exists) {
                const ud = userDoc.data();
                if (ud.avatar) data.driverProfileAvatar = ud.avatar;
                if (ud.goals) data.driverGoals = JSON.stringify(ud.goals);
                if (ud.scheduleSettings) data.scheduleSettings = JSON.stringify(ud.scheduleSettings);
            }
        } catch (e) {
            console.warn('⚠️ Firestore при сборе бэкапа:', e.code || e.message);
        }
    }

    return data;
}

function collectExtraLocalStorageKeys() {
    const known = new Set(BACKUP_KEYS);
    const extra = {};
    Object.keys(localStorage).forEach(key => {
        if (known.has(key)) return;
        if (/^(driver|repair|fuel|schedule|vehicle|shift|appState|historyViewMode|currentDeliveryService|__)/i.test(key)) {
            try { extra[key] = JSON.parse(localStorage.getItem(key)); }
            catch (e) { extra[key] = localStorage.getItem(key); }
        }
    });
    return extra;
}

function buildBackupStats(data) {
    const repairRecords = Array.isArray(data.repair_records) ? data.repair_records : [];
    const fuelLogs = Array.isArray(data.driverFuelLogs) ? data.driverFuelLogs : [];
    const vehicles = Array.isArray(data.driverVehicles) ? data.driverVehicles : [];
    const records = Array.isArray(data.driverRecords) ? data.driverRecords : [];
    const shifts = Array.isArray(data.driverShifts) ? data.driverShifts : [];
    const tariffs = Array.isArray(data.driverTariffs) ? data.driverTariffs : [];
    const avatar = data.driverProfileAvatar;

    // ⭐ Статистика по сервисам тарифов
    const services = new Set(tariffs.map(t => (t && t.service) ? t.service : 'x5'));

    let photosCount = 0, receiptsCount = 0, documentsCount = 0;

    repairRecords.forEach(r => {
        const hasReceipt = r.receiptPhotoUrl && String(r.receiptPhotoUrl).length > 100;
        const hasDocument = r.documentPhotoUrl && String(r.documentPhotoUrl).length > 100;
        if (hasReceipt) { receiptsCount++; photosCount++; }
        if (hasDocument) { documentsCount++; photosCount++; }
    });

    const vehicleStats = {};
    vehicles.forEach(v => {
        vehicleStats[v.id] = { name: v.name || 'Неизвестно', plate: v.plate || '', fuelCount: 0, repairCount: 0, fuelTotal: 0, repairTotal: 0 };
    });

    const ensure = (vId) => {
        if (!vehicleStats[vId]) {
            vehicleStats[vId] = { name: 'Неизвестное авто', plate: '', fuelCount: 0, repairCount: 0, fuelTotal: 0, repairTotal: 0 };
        }
        return vehicleStats[vId];
    };

    fuelLogs.forEach(log => {
        const v = ensure(log.vehicleId || 'default');
        v.fuelCount++;
        v.fuelTotal += Number(log.amount) || 0;
    });

    repairRecords.forEach(r => {
        const v = ensure(r.vehicleId || 'default');
        v.repairCount++;
        v.repairTotal += Number(r.total) || 0;
    });

    let totalSize = 0;
    Object.values(data).forEach(v => {
        try { totalSize += JSON.stringify(v).length; } catch (e) {}
    });

    return {
        itemsCount: Object.keys(data).length,
        totalSizeKB: (totalSize / 1024).toFixed(1),
        totalSizeMB: (totalSize / 1024 / 1024).toFixed(2),
        recordsCount: records.length,
        tariffsCount: tariffs.length,                    // ⭐
        servicesCount: services.size,                    // ⭐
        servicesList: Array.from(services).sort(),       // ⭐
        fuelLogsCount: fuelLogs.length,
        repairCount: repairRecords.length,
        shiftsCount: shifts.length,
        vehiclesCount: vehicles.length,
        hasAvatar: !!(avatar && avatar.length > 100),
        photosCount, receiptsCount, documentsCount,
        vehicleStats
    };
}

// ============================================
// 📦 СОЗДАНИЕ ПОЛНОГО БЭКАПА
// ============================================
async function createFullBackupAsync() {
    console.log(`📦 Создание полного бэкапа (v${BACKUP_VERSION})...`);
    const data = await collectAllDataForBackup();
    const extra = collectExtraLocalStorageKeys();
    Object.assign(data, extra);

    const backup = {
        version: BACKUP_VERSION,
        createdAt: new Date().toISOString(),
        appVersion: '4.0',
        data
    };

    const stats = buildBackupStats(data);
    console.log('📊 Статистика бэкапа:', stats);
    return { backup, json: JSON.stringify(backup, null, 2), stats };
}

function createFullBackup() {
    const data = {};
    BACKUP_KEYS.forEach(key => {
        const value = localStorage.getItem(key);
        if (value !== null) {
            try { data[key] = JSON.parse(value); }
            catch (e) { data[key] = value; }
        }
    });

    Object.entries({
        driverRecords: window.records,
        driverTariffs: window.tariffs,
        driverFuelLogs: window.fuelLogs,
        repair_records: window.repairRecords,
        driverVehicles: window.vehicles,
        driverShifts: window.shifts,
    }).forEach(([key, val]) => {
        if (Array.isArray(val) && val.length > (data[key]?.length || 0)) data[key] = val;
    });

    const backup = { version: BACKUP_VERSION, createdAt: new Date().toISOString(), appVersion: '4.0', data };
    return { backup, json: JSON.stringify(backup, null, 2), stats: buildBackupStats(data) };
}

// ============================================
// 💾 ЭКСПОРТ
// ============================================
async function exportFullBackup() {
    // ⭐ Открываем красивое окно загрузки
    showLoadingModal('Сбор данных для бэкапа…', 'Записи, тарифы, настройки');
    setLoadingProgress(20);
    
    try {
        const { json, stats } = await createFullBackupAsync();
        
        // ⭐ Обновляем текст и прогресс
        updateLoadingModal('Сохранение файла…', 'Формирование JSON');
        setLoadingProgress(60);
        
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const date = new Date().toISOString().split('T')[0];
        const time = new Date().toTimeString().split(' ')[0].replace(/:/g, '-');
        const filename = `${BACKUP_FILENAME_PREFIX}_${date}_${time}.json`;
        
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        // ⭐ Завершаем прогресс и показываем «Готово!»
        setLoadingProgress(100);
        updateLoadingModal('Готово!', `Файл: ${filename}`);
        
        // ⭐ Плавно закрываем через 800ms
        setTimeout(hideLoadingModal, 800);
        
        // ⭐ Формируем статистику
        let message = `✅ Бэкап создан!\n\n`;
        message += `📝 Записей: ${stats.recordsCount}\n`;
        message += `📋 Тарифов: ${stats.tariffsCount}`;
        if (stats.servicesCount > 0) {
            message += ` (сервисов: ${stats.servicesCount} — ${stats.servicesList.join(', ')})`;
        } else {
            message += ` (не заданы)`;
        }
        message += `\n`;
        message += `⛽ Заправок: ${stats.fuelLogsCount}\n`;
        message += `🔧 Ремонтов: ${stats.repairCount}\n`;
        message += `📅 Смен: ${stats.shiftsCount}\n`;
        message += `🚗 Авто: ${stats.vehiclesCount}\n`;
        
        if (stats.vehiclesCount > 0) {
            message += `\n📊 По автомобилям:\n`;
            Object.values(stats.vehicleStats).forEach(v => {
                message += `  • ${v.name}${v.plate ? ' (' + v.plate + ')' : ''}\n`;
                message += `    Заправок: ${v.fuelCount} (${fmtMoney(v.fuelTotal)})\n`;
                message += `    Ремонтов: ${v.repairCount} (${fmtMoney(v.repairTotal)})\n`;
            });
        }
        
        message += `\n📸 Фото: ${stats.photosCount} (чеков: ${stats.receiptsCount}, документов: ${stats.documentsCount})\n`;
        message += `👤 Аватар: ${stats.hasAvatar ? 'есть' : 'нет'}\n`;
        message += `📏 Размер: ${stats.totalSizeMB} МБ`;
        
        // ⭐ Показываем статистику через iOS-alert (если есть) или обычный alert
        if (typeof window.showIOSAlert === 'function') {
            window.showIOSAlert(message);
        } else {
            alert(message);
        }
    } catch (error) {
        console.error('❌ Ошибка экспорта:', error);
        // ⭐ Закрываем окно загрузки при ошибке
        hideLoadingModal(true);
        if (typeof window.showIOSAlert === 'function') {
            window.showIOSAlert('❌ Ошибка создания бэкапа: ' + error.message);
        } else {
            alert('❌ Ошибка создания бэкапа: ' + error.message);
        }
    }
}

// ============================================
// 📂 ИМПОРТ
// ============================================
function importFullBackup() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';

    input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (!confirm(`⚠️ Восстановление из бэкапа!\n\nФайл: ${file.name}\nРазмер: ${(file.size / 1024 / 1024).toFixed(2)} МБ\n\nВСЕ текущие данные будут заменены!\n\nПродолжить?`)) return;

        try {
            const text = await file.text();
            const backup = JSON.parse(text);
            if (backup.version && backup.version !== BACKUP_VERSION) {
                console.warn(`⚠️ Версия бэкапа (${backup.version}) ≠ текущей (${BACKUP_VERSION})`);
            }
            await restoreFromBackup(backup);
        } catch (error) {
            console.error('❌ Ошибка чтения файла:', error);
            alert('❌ Файл повреждён или неверный формат:\n' + error.message);
        }
    };

    input.click();
}

// ============================================
// 🔄 ВОССТАНОВЛЕНИЕ
// ============================================
async function restoreFromBackup(backup) {
    console.log('🔄 Восстановление из бэкапа версии', backup.version);

    const rawData = backup.data || backup;
    const overlay = showProgressOverlay('Восстановление данных...');

    try {
        // 1. Флаг — чтобы onSnapshot / saveData не перезаписывали данные
        window._isResetting = true;

        // 2. Отписываемся от всех слушателей Firebase
        unsubscribeAllFirebaseListeners();

        // 3. НОРМАЛИЗАЦИЯ КЛЮЧЕЙ
        const normalizedData = {};
        const keyMap = {
            'driverRecords': 'driverRecords', 'records': 'driverRecords',
            'driverTariffs': 'driverTariffs', 'tariffs': 'driverTariffs',
            'driverFuelLogs': 'driverFuelLogs', 'fuelLogs': 'driverFuelLogs',
            'repair_records': 'repair_records', 'repairRecords': 'repair_records',
            'driverVehicles': 'driverVehicles', 'vehicles': 'driverVehicles',
            'driverShifts': 'driverShifts', 'shifts': 'driverShifts',
            'currentVehicleId': 'currentVehicleId',
            'currentDeliveryService': 'currentDeliveryService',   // ⭐
            'driverProfileAvatar': 'driverProfileAvatar',
            'driverGoals': 'driverGoals',
            'scheduleSettings': 'scheduleSettings',
            'driverTheme': 'driverTheme',
            'appState': 'appState',
            'historyViewMode': 'historyViewMode'
        };

        for (const [key, value] of Object.entries(rawData)) {
            const normalizedKey = keyMap[key] || key;
            if (BACKUP_KEYS.includes(normalizedKey)) {
                normalizedData[normalizedKey] = value;
            }
        }

        // 4. Чистим localStorage
        BACKUP_KEYS.forEach(key => localStorage.removeItem(key));

        // 5. Восстанавливаем в localStorage и in-memory
        let restoredCount = 0;
        for (const [key, value] of Object.entries(normalizedData)) {
            try {
                const str = typeof value === 'string' ? value : JSON.stringify(value);
                localStorage.setItem(key, str);
                restoredCount++;

                if (key === 'driverRecords')     window.records = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'driverTariffs')     window.tariffs = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'driverFuelLogs')    window.fuelLogs = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'repair_records')    window.repairRecords = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'driverVehicles')    window.vehicles = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'driverShifts')      window.shifts = Array.isArray(value) ? value : JSON.parse(str);
                if (key === 'currentVehicleId')  window.currentVehicleId = value;
                if (key === 'currentDeliveryService') window.currentDeliveryService = value;  // ⭐
            } catch (e) {
                console.error(`❌ Ошибка восстановления ${key}:`, e);
            }
        }
        console.log(`✅ Восстановлено в localStorage: ${restoredCount} ключей`);

        // 6. Firestore
        const fbDb = getFirebaseDb();
        const user = getCurrentUser();
        let fbRestored = { ok: 0, fail: 0 };

        if (fbDb && user) {
            updateProgressOverlay(overlay, 'Синхронизация с Firebase...', false);
            fbRestored = await pushBackupToFirestore(fbDb, user, normalizedData);
            console.log(`✅ Восстановлено в Firestore: ${fbRestored.ok}, ошибок: ${fbRestored.fail}`);
        } else {
            console.warn('⚠️ Firebase недоступен — данные восстановлены только локально');
        }

        overlay.remove();

        let msg = `✅ Данные восстановлены!\n\n`;
        msg += `📦 Локально: ${restoredCount} элементов\n`;
        if (fbDb && user) {
            msg += `☁️ В облако: ${fbRestored.ok} записей (ошибок: ${fbRestored.fail})\n`;
        } else {
            msg += `☁️ Firebase: не авторизован (только локально)\n`;
        }
        msg += `\nПриложение перезагрузится.`;
        alert(msg);

        setTimeout(() => location.reload(), 1500);
    } catch (error) {
        overlay.remove();
        console.error('❌ Ошибка восстановления:', error);
        alert('❌ Ошибка восстановления: ' + error.message);
    } finally {
        // ⭐ Снимаем флаг позже, чтобы фоновые загрузки точно не стартовали раньше reload
        setTimeout(() => { window._isResetting = false; }, 2500);
    }
}

/**
 * 🔧 Пишет все данные из бэкапа в Firestore (батчами).
 *   • Коллекция чистится ВСЕГДА (даже если бэкап пустой).
 *   • Для records/tariffs — новый auto-id (защита от старых Date.now()/uuid).
 *   • Для fuelLogs/repair_records/vehicles/shifts — сохраняем id (связи).
 */
async function pushBackupToFirestore(fbDb, user, data) {
    const userRef = fbDb.collection('users').doc(user.uid);
    let ok = 0;
    let fail = 0;

    const colMap = {
        'driverRecords': 'records',
        'driverTariffs': 'tariffs',
        'driverFuelLogs': 'fuelLogs',
        'repair_records': 'repair_records',
        'driverVehicles': 'vehicles',
        'driverShifts': 'shifts',
    };

    for (const [lsKey, colName] of Object.entries(colMap)) {
        const items = data[lsKey];

        // ⭐ Всегда чистим коллекцию (даже если items пуст)
        try {
            const colRef = userRef.collection(colName);
            let safety = 0;
            while (safety++ < 50) {
                const snap = await colRef.limit(400).get();
                if (snap.empty) break;
                const batch = fbDb.batch();
                snap.docs.forEach(d => batch.delete(d.ref));
                await batch.commit();
                if (snap.size < 400) break;
            }
        } catch (e) {
            console.warn(`⚠️ Очистка ${colName}:`, e.code || e.message);
        }

        if (!Array.isArray(items) || items.length === 0) continue;

        const preserveId = PRESERVE_ID_COLLECTIONS.includes(colName);

        for (let i = 0; i < items.length; i += 400) {
            const chunk = items.slice(i, i + 400);
            const batch = fbDb.batch();
            chunk.forEach(item => {
                const payload = { ...item };
                const docId = payload.id;
                delete payload.id;

                const docRef = (preserveId && docId && isLikelyFirebaseId(String(docId)))
                    ? userRef.collection(colName).doc(String(docId))
                    : (preserveId && docId)
                        ? userRef.collection(colName).doc(String(docId))
                        : userRef.collection(colName).doc();

                batch.set(docRef, payload);
            });
            try {
                await batch.commit();
                ok += chunk.length;
            } catch (e) {
                fail += chunk.length;
                console.error(`❌ ${colName} батч:`, e.code || e.message);
            }
        }
    }

    // Поля пользователя (аватар, цели, расписание)
    try {
        const update = {};
        if (data.driverProfileAvatar) update.avatar = data.driverProfileAvatar;
        if (data.driverGoals) {
            try { update.goals = typeof data.driverGoals === 'string' ? JSON.parse(data.driverGoals) : data.driverGoals; } catch (e) {}
        }
        if (data.scheduleSettings) {
            try { update.scheduleSettings = typeof data.scheduleSettings === 'string' ? JSON.parse(data.scheduleSettings) : data.scheduleSettings; } catch (e) {}
        }
        if (Object.keys(update).length > 0) {
            await userRef.set(update, { merge: true });
            ok++;
        }
    } catch (e) {
        fail++;
        console.error('❌ Поля пользователя:', e.code || e.message);
    }

    return { ok, fail };
}

// ============================================
// 🧹 ОТПИСКА ОТ FIREBASE
// ============================================
function unsubscribeAllFirebaseListeners() {
    if (Array.isArray(window._fbListeners) && window._fbListeners.length > 0) {
        const snapshot = [...window._fbListeners];
        snapshot.forEach(unsub => { try { unsub(); } catch (e) {} });
        window._fbListeners = [];
        console.log(`🔕 Отписались от ${snapshot.length} слушателей`);
    }

    ['unsubscribeRepairs', 'unsubscribeVehicles', 'unsubscribeFuel', 'unsubscribeShifts', 'unsubscribeUserDoc']
        .forEach(name => {
            if (typeof window[name] === 'function') {
                try { window[name](); } catch (e) {}
                window[name] = null;
            }
        });

    window._isLoggingOut = true;
    setTimeout(() => { window._isLoggingOut = false; }, 2500);
}

function clearInMemoryState() {
    if (typeof window.records !== 'undefined') window.records = [];
    if (typeof window.tariffs !== 'undefined') window.tariffs = [];
    if (typeof window.fuelLogs !== 'undefined') window.fuelLogs = [];
    if (typeof window.repairRecords !== 'undefined') window.repairRecords = [];
    if (typeof window.vehicles !== 'undefined') window.vehicles = [];
    if (typeof window.shifts !== 'undefined') window.shifts = [];

    try { records = []; } catch (e) {}
    try { tariffs = []; } catch (e) {}
    try { fuelLogs = []; } catch (e) {}
    try { currentVehicleId = null; } catch (e) {}
    if (typeof window.currentVehicleId !== 'undefined') window.currentVehicleId = null;
}

// ============================================
// 🔥 ОЧИСТКА FIRESTORE
// ============================================
async function clearFirebaseUserData() {
    const fbDb = getFirebaseDb();
    const user = getCurrentUser();

    if (!fbDb || !user) {
        console.log('ℹ️ Firebase недоступен — пропускаем облачную очистку');
        return { skipped: true, errors: [] };
    }

    const userRef = fbDb.collection('users').doc(user.uid);
    const errors = [];

    for (const colName of FIRESTORE_COLLECTIONS) {
        try {
            const colRef = userRef.collection(colName);
            let totalDeleted = 0;
            let safety = 0;
            while (safety++ < 50) {
                const snap = await colRef.limit(400).get();
                if (snap.empty) break;
                const batch = fbDb.batch();
                snap.docs.forEach(d => batch.delete(d.ref));
                await batch.commit();
                totalDeleted += snap.size;
                if (snap.size < 400) break;
            }
            console.log(`✅ ${colName}: удалено ${totalDeleted}`);
        } catch (error) {
            console.error(`❌ ${colName}:`, error.code || error.message);
            errors.push({ col: colName, error: error.code || error.message });
        }
    }

    try {
        const del = getFirebaseFieldValueDelete();
        if (del) {
            const update = {};
            FIRESTORE_USER_FIELDS.forEach(f => { update[f] = del; });
            await userRef.set(update, { merge: true });
            console.log('✅ Поля пользователя очищены:', FIRESTORE_USER_FIELDS.join(', '));
        } else {
            console.warn('⚠️ FieldValue.delete() недоступен');
        }
    } catch (error) {
        console.error('❌ Поля пользователя:', error.code || error.message);
        errors.push({ col: 'users/{uid}', error: error.code || error.message });
    }

    return { skipped: false, errors };
}

// ============================================
// 🔥 ПОЛНЫЙ СБРОС
// ============================================
async function resetAllAppData() {
    if (!confirm('⚠️ ПОЛНЫЙ СБРОС!\n\nБудут удалены ВСЕ данные (локальные + облачные):\n• Записи работы\n• Тарифы\n• Топливо\n• Ремонты (фото)\n• Смены\n• Автомобили\n• Настройки, цели, аватар\n\nОтменить нельзя!\n\nПродолжить?')) return;
    if (!confirm('🔴 ТОЧНО уверены?\n\nДанные удалятся из браузера И из Firebase навсегда!')) return;

    const overlay = showProgressOverlay('Удаление данных...');
    window._isResetting = true;

    try {
        unsubscribeAllFirebaseListeners();
        clearInMemoryState();

        // localStorage
        BACKUP_KEYS.forEach(key => localStorage.removeItem(key));
        Object.keys(localStorage).forEach(key => {
            if (/^(driver|repair|schedule|appState|historyViewMode|currentVehicle|currentDeliveryService|connectionMode|__)/.test(key)) {
                localStorage.removeItem(key);
            }
        });
        console.log('✅ localStorage очищен');

        // Firestore
        const fbResult = await clearFirebaseUserData();

        if (fbResult.skipped) {
            updateProgressOverlay(overlay, '⚠️ Пользователь не авторизован.\nЛокальные данные удалены.', true);
            setTimeout(() => location.reload(), 2500);
            return;
        }

        if (fbResult.errors?.length > 0) {
            const errText = fbResult.errors.map(e => `• ${e.col}: ${e.error}`).join('\n');
            updateProgressOverlay(overlay, '❌ Ошибки Firestore:\n\n' + errText, true);
            setTimeout(() => location.reload(), 5000);
            return;
        }

        updateProgressOverlay(overlay, '✅ Все данные удалены.\nПерезагрузка...', true);
        setTimeout(() => location.reload(), 1200);
    } catch (error) {
        console.error('❌ Ошибка сброса:', error);
        updateProgressOverlay(overlay, '❌ Ошибка: ' + error.message, true);
        setTimeout(() => location.reload(), 3000);
    } finally {
        setTimeout(() => { window._isResetting = false; }, 2000);
    }
}

// ============================================
// 🎨 ОВЕРЛЕЙ
// ============================================
function showProgressOverlay(message) {
    const overlay = document.createElement('div');
    overlay.id = 'reset-overlay';
    overlay.style.cssText = `
        position: fixed; inset: 0; z-index: 999999;
        background: rgba(0,0,0,0.6);
        backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
        display: flex; align-items: center; justify-content: center;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
    `;
    overlay.innerHTML = `
        <div style="background:#fff;border-radius:20px;padding:32px 28px;max-width:340px;width:90%;
                    text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.3);">
            <div class="reset-spinner" style="width:48px;height:48px;margin:0 auto 16px;
                border:4px solid #e5e7eb;border-top-color:#007AFF;border-radius:50%;
                animation:reset-spin 1s linear infinite;"></div>
            <div class="reset-message" style="font-size:16px;font-weight:600;color:#1f2937;line-height:1.4;white-space:pre-line;">
                ${message}
            </div>
        </div>
        <style>@keyframes reset-spin { to { transform: rotate(360deg); } }</style>
    `;
    document.body.appendChild(overlay);
    return overlay;
}

function updateProgressOverlay(overlay, message, hideSpinner = false) {
    if (!overlay) return;
    const spinner = overlay.querySelector('.reset-spinner');
    const msg = overlay.querySelector('.reset-message');
    if (spinner && hideSpinner) spinner.style.display = 'none';
    if (msg) msg.textContent = message;
}

// ============================================
// ЭКСПОРТ В ГЛОБАЛЬНУЮ ОБЛАСТЬ
// ============================================
window.exportFullBackup = exportFullBackup;
window.importFullBackup = importFullBackup;
window.resetAllAppData = resetAllAppData;
window.createFullBackup = createFullBackup;
window.createFullBackupAsync = createFullBackupAsync;
window.restoreFromBackup = restoreFromBackup;
window.clearFirebaseUserData = clearFirebaseUserData;
window.unsubscribeAllFirebaseListeners = unsubscribeAllFirebaseListeners;

console.log(`✅ Модуль бэкапа и полного сброса загружен (v${BACKUP_VERSION})`);