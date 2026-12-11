// ============================================
// МОДУЛЬ ВВОДА ДАННЫХ ЗА ДЕНЬ (entry-module.js) v5.10
// ============================================
// Ключевые изменения v5.10 (относительно v5.9):
//   • ⭐ ФИКС: регулярка кандидатов «К выплате» — теперь берёт
//        полные числа (6593,39), а не обрезает до 659.
//   • ⭐ ФИКС: фильтр правдоподобия (>=100) + дедупликация кандидатов.
//   • ⭐ ФИКС: правка одного поля НЕ меняет другое (qty↔money отвязаны).
//   • ⭐ ФИКС: смена даты НЕ затирает ручные/OCR-суммы
//        (пересчитывает только recomputed-суммы).
//   • ⭐ Чистые сообщения предупреждений (без артефактов строк).
// ============================================

(function () {
    'use strict';

    let entryModalOverlay = null;
    let isModalOpen = false;
    let currentService = 'x5';
    try {
        const saved = localStorage.getItem('currentDeliveryService');
        if (saved) currentService = saved;
    } catch (e) {}
    const autoCalcState = {};

    // ============================================
    // 1. КОНФИГУРАЦИЯ СЕРВИСОВ
    // ============================================
    const DELIVERY_SERVICES = {
        x5: {
            id: 'x5', name: 'X5 Доставка', shortName: 'X5', icon: 'storefront-outline', color: '#ff6600',
            description: 'Пятёрочка, Перекрёсток, Чижик',
            fields: { production: ['pickup', 'delivery', 'distance', 'weight'], bonuses: ['loadPay', 'bonusPay', 'rating', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['pickup', 'delivery', 'km', 'weight']
        },
        yandex: {
            id: 'yandex', name: 'Яндекс Еда', shortName: 'Яндекс', icon: 'restaurant-outline', color: '#ffc400',
            description: 'Яндекс Еда / Лавка / Про',
            fields: { production: ['orders', 'distance'], bonuses: ['surgePay', 'guaranteePay', 'promoPay', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax', 'phoneCost'] },
            tariffs: ['order', 'km']
        },
        deliveryClub: {
            id: 'deliveryClub', name: 'Delivery Club', shortName: 'DC', icon: 'bicycle-outline', color: '#00aaff',
            description: 'Доставка ресторанов',
            fields: { production: ['pickup', 'delivery', 'distance'], bonuses: ['zoneBonus', 'weatherBonus', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['pickup', 'delivery', 'km']
        },
        samokat: {
            id: 'samokat', name: 'Самокат', shortName: 'Самокат', icon: 'bag-outline', color: '#ff3366',
            description: 'Даркстор Самокат',
            fields: { production: ['orders', 'distance'], bonuses: ['shiftBonus', 'ratingBonus', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['order', 'km']
        },
        ozon: {
            id: 'ozon', name: 'Ozon Fresh', shortName: 'Ozon', icon: 'cube-outline', color: '#005bff',
            description: 'Ozon Fresh / Rocket',
            fields: { production: ['delivery', 'distance', 'weight'], bonuses: ['volumeBonus', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['delivery', 'km', 'weight']
        },
        wildberries: {
            id: 'wildberries', name: 'Wildberries', shortName: 'WB', icon: 'bag-handle-outline', color: '#cb11ab',
            description: 'WB доставка / ПВЗ',
            fields: { production: ['orders', 'distance'], bonuses: ['shiftBonus', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['order', 'km']
        },
        custom: {
            id: 'custom', name: 'Другой сервис', shortName: 'Другое', icon: 'settings-outline', color: '#9ca3af',
            description: 'Произвольный сервис доставки',
            fields: { production: ['orders', 'distance'], bonuses: ['bonusPay', 'tips'], expenses: ['fuelCost', 'repairCost', 'tax'] },
            tariffs: ['order', 'km']
        }
    };
    if (!DELIVERY_SERVICES[currentService]) currentService = 'x5';

    // ============================================
    // 2. ОПРЕДЕЛЕНИЯ ПОЛЕЙ
    // ============================================
    const FIELD_DEFS = {
        pickup:   { label: 'Забор (шт)',  icon: 'arrow-down-circle-outline', color: 'green',  qtyId: 'orders-pickup',   priceId: 'pay-pickup',   tariffKey: 'pickup',   toggleable: false },
        delivery: { label: 'Выдача (шт)', icon: 'arrow-up-circle-outline',   color: 'blue',   qtyId: 'orders-delivery', priceId: 'pay-delivery', tariffKey: 'delivery', toggleable: false },
        orders:   { label: 'Заказы (шт)', icon: 'list-outline',              color: 'green',  qtyId: 'orders-count',    priceId: 'pay-orders',   tariffKey: 'order',    toggleable: true  },
        distance: { label: 'Км',          icon: 'navigate-outline',          color: 'cyan',   qtyId: 'distance',        priceId: 'pay-distance', tariffKey: 'km',       toggleable: true  },
        weight:   { label: 'Вес (кг)',    icon: 'scale-outline',             color: 'purple', qtyId: 'weight',          priceId: 'pay-weight',   tariffKey: 'weight',   toggleable: true  }
    };

    const BONUS_DEFS = {
        loadPay:      { label: 'Нагрузка (₽)',        icon: 'layers-outline',           color: 'orange' },
        bonusPay:     { label: 'Бонус (₽)',           icon: 'gift-outline',             color: 'red' },
        rating:       { label: 'Рейтинг (₽)',         icon: 'trophy-outline',           color: 'yellow' },
        tips:         { label: 'Чаевые (₽)',          icon: 'cash-outline',             color: 'green' },
        surgePay:     { label: 'Повыш. спрос (₽)',    icon: 'flash-outline',            color: 'red' },
        guaranteePay: { label: 'Гарантия (₽)',        icon: 'shield-checkmark-outline', color: 'blue' },
        promoPay:     { label: 'Промокоды (₽)',       icon: 'ticket-outline',           color: 'purple' },
        zoneBonus:    { label: 'Зональный бонус (₽)', icon: 'map-outline',              color: 'cyan' },
        weatherBonus: { label: 'Погодный бонус (₽)',  icon: 'cloud-outline',            color: 'blue' },
        shiftBonus:   { label: 'Бонус за смену (₽)',  icon: 'briefcase-outline',        color: 'orange' },
        ratingBonus:  { label: 'Бонус за рейтинг (₽)',icon: 'star-outline',             color: 'yellow' },
        volumeBonus:  { label: 'Объёмный бонус (₽)',  icon: 'bar-chart-outline',        color: 'green' }
    };

    const EXPENSE_DEFS = {
        fuelCost:   { label: 'Бензин (₽)', icon: 'flame-outline',     color: 'orange' },
        repairCost: { label: 'Ремонт (₽)', icon: 'construct-outline', color: 'red' },
        tax:        { label: 'Налог (₽)',  icon: 'receipt-outline',   color: 'blue' },
        phoneCost:  { label: 'Связь (₽)',  icon: 'call-outline',      color: 'green' }
    };

    // ============================================
    // 3. CSS
    // ============================================
    function injectStyles() {
        if (document.getElementById('entry-module-styles-v50')) return;
        const s = document.createElement('style');
        s.id = 'entry-module-styles-v50';
        s.textContent = `
            .entry-modal { box-sizing: border-box; width: min(94vw, 640px); max-width: 640px; }
            .entry-modal-header { display: flex; align-items: center; gap: 10px; flex-wrap: nowrap; }
            .entry-modal-title { flex: 1 1 auto; min-width: 0; margin: 0; }
            .entry-modal-close { flex: 0 0 auto; }

            .service-selector { box-sizing: border-box; width: 100%; background: rgba(255,255,255,0.04);
                border-radius: 12px; padding: 12px; margin-bottom: 14px; border: 1px solid rgba(255,255,255,0.08); }
            .service-selector-label { display: flex; align-items: center; gap: 8px; font-size: 12px;
                color: #9ca3af; margin-bottom: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; }
            .service-buttons { 
    display: grid; 
    grid-template-columns: repeat(3, 1fr); /* 3 колонки одинаковой ширины */
    gap: 8px; 
    width: 100%;
}
.service-btn { 
    display: flex; 
    align-items: center; 
    justify-content: center; /* Центрируем иконку и текст */
    gap: 6px; 
    padding: 8px 6px;
    border-radius: 10px; 
    border: 2px solid var(--sc, #888); 
    background: transparent;
    color: #e5e7eb; 
    font-size: 13px; 
    font-weight: 600; 
    cursor: pointer;
    transition: background .15s ease, opacity .15s ease; 
    opacity: .55; 
    width: 100%; /* Занимаем всю ширину ячейки */
    box-sizing: border-box;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1; 
}
            .service-btn ion-icon { font-size: 16px; color: var(--sc, #888); }
            .service-btn:hover { opacity: .85; }
            .service-btn.active { opacity: 1; color: #fff;
                background: var(--sc-bg, rgba(255,255,255,0.10));
                box-shadow: 0 0 0 1px var(--sc, #888), 0 4px 14px rgba(0,0,0,0.35); }
            .service-description { margin-top: 10px; font-size: 12px; font-style: italic; color: #9ca3af; }

            .ocr-row { margin-bottom: 14px; }
            .ocr-btn { width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px;
                padding: 12px; border-radius: 12px; background: linear-gradient(135deg, #3b82f6, #8b5cf6);
                color: #fff; border: none; cursor: pointer; font-size: 14px; font-weight: 600;
                transition: transform .15s ease, opacity .15s ease; }
            .ocr-btn:hover { opacity: .9; transform: translateY(-1px); }
            .ocr-btn:active { transform: translateY(0); }
            .ocr-btn ion-icon { font-size: 20px; }
            .ocr-btn:disabled { opacity: .5; cursor: not-allowed; transform: none; }

            .entry-modal-body .form-row { display: flex; flex-direction: row; flex-wrap: wrap; gap: 10px; }
            .entry-modal-body .form-group { flex: 1 1 150px; min-width: 0; box-sizing: border-box; }
            .entry-modal-body .form-group label {
                display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
            .entry-modal-body .btn-auto-toggle { margin-left: auto; background: none; border: none;
                color: #9ca3af; cursor: pointer; padding: 2px; font-size: 15px; line-height: 1; }
            .entry-modal-body .btn-auto-toggle.manual-mode { color: #ef4444; }
            .entry-modal-body .auto-hint { font-size: 11px; color: #22c55e; white-space: nowrap; }
            .entry-modal-body .auto-hint.manual { color: #ef4444; }
            .entry-modal-body input, .entry-modal-body select { width: 100%; box-sizing: border-box; min-width: 0; }

            .tariff-badge.tariff-pickup  { border-left: 3px solid #22c55e; }
            .tariff-badge.tariff-delivery{ border-left: 3px solid #3b82f6; }
            .tariff-badge.tariff-km      { border-left: 3px solid #06b6d4; }
            .tariff-badge.tariff-weight  { border-left: 3px solid #a855f7; }
            .tariff-badge.tariff-order   { border-left: 3px solid #22c55e; }
            .tariff-badge.no-tariff      { border-left: 3px solid #ef4444; color: #ef4444; }

            /* ===== v5.10: OCR Review Modal ===== */
            .ocr-review-overlay { position: fixed; inset: 0; z-index: 999998;
                background: rgba(0,0,0,0.8); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
                display: flex; align-items: flex-end; justify-content: center; padding: 0;
                opacity: 0; pointer-events: none; transition: opacity .2s ease; }
            .ocr-review-overlay.visible { opacity: 1; pointer-events: auto; }
            .ocr-review-modal { box-sizing: border-box; width: 100%; max-width: 760px;
                max-height: 94vh; display: flex; flex-direction: column; background: #0f172a;
                border-top-left-radius: 20px; border-top-right-radius: 20px;
                box-shadow: 0 -10px 40px rgba(0,0,0,0.6); color: #e5e7eb;
                font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
                transform: translateY(100%); transition: transform .25s ease; overflow: hidden; }
            .ocr-review-overlay.visible .ocr-review-modal { transform: translateY(0); }
            @media (min-width: 768px) {
                .ocr-review-overlay { align-items: center; padding: 16px; }
                .ocr-review-modal { border-radius: 18px; max-height: 92vh;
                    border: 1px solid rgba(255,255,255,0.10); }
            }
            .ocr-review-header { display: flex; align-items: center; gap: 10px; padding: 14px 16px;
                border-bottom: 1px solid rgba(255,255,255,0.08); flex: 0 0 auto; }
            .ocr-review-header h3 { margin: 0; font-size: 16px; flex: 1 1 auto; min-width: 0;
                word-break: break-word; }
            .ocr-review-body { overflow-y: auto; padding: 12px 14px; flex: 1 1 auto;
                -webkit-overflow-scrolling: touch; min-height: 0; }
            .ocr-review-footer { display: flex; gap: 10px; padding: 12px 14px;
                border-top: 1px solid rgba(255,255,255,0.08); flex: 0 0 auto;
                padding-bottom: max(12px, env(safe-area-inset-bottom)); }
            .ocr-review-footer .btn { flex: 1 1 0; padding: 12px; font-size: 14px; }

            .ocr-sec { margin-bottom: 12px; }
            .ocr-sec-title { display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 700;
                text-transform: uppercase; letter-spacing: .6px; color: #9ca3af; margin: 0 0 8px; }

            .ocr-cards { display: flex; flex-direction: column; gap: 8px; width: 100%; }
            .ocr-card { display: flex; flex-direction: column; background: rgba(255,255,255,0.04);
                border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 10px 12px; gap: 8px;
                box-sizing: border-box; width: 100%; }
            .ocr-card-head { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600;
                width: 100%; flex-wrap: wrap; }
            .ocr-card-head .lbl { flex: 1 1 auto; min-width: 0; }
            .ocr-card-head .rate { font-size: 11px; color: #6b7280; white-space: nowrap; }
            .ocr-card-head .status { font-size: 18px; flex: 0 0 auto; }

            .ocr-card-row { display: flex; align-items: center; gap: 8px; width: 100%; }
            .ocr-card-row label { font-size: 11px; color: #9ca3af; min-width: 62px; flex-shrink: 0; }
            .ocr-card-row.qty-row label { color: #60a5fa; }
            .ocr-card-row.money-row label { color: #fbbf24; }
            .ocr-card-row input { flex: 1 1 auto; min-width: 0; width: 100%; box-sizing: border-box;
                background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
                border-radius: 8px; color: #e5e7eb; padding: 8px 9px; font-size: 14px; text-align: right; }
            .ocr-card-row input:focus { outline: none; border-color: #3b82f6; background: rgba(59,130,246,0.1); }
            .ocr-card-row input.missing { border-color: rgba(239,68,68,0.5); }
            .ocr-card.bonus .ocr-card-row.qty-row { display: none; }

            @media (min-width: 768px) {
                .ocr-cards { display: none; }
                .ocr-table-wrap { display: block !important; }
                .ocr-table { width: 100%; border-collapse: collapse; }
                .ocr-table th { text-align: left; font-size: 10px; color: #6b7280; font-weight: 600;
                    padding: 4px 6px; border-bottom: 1px solid rgba(255,255,255,0.08); text-transform: uppercase; }
                .ocr-table td { padding: 6px; border-bottom: 1px solid rgba(255,255,255,0.05); vertical-align: middle; }
                .ocr-table .lbl { display: flex; align-items: center; gap: 8px; font-size: 13px; white-space: nowrap; }
                .ocr-table input { width: 100%; box-sizing: border-box; background: rgba(255,255,255,0.05);
                    border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; color: #e5e7eb;
                    padding: 7px 9px; font-size: 13px; text-align: right; }
                .ocr-table input:focus { outline: none; border-color: #3b82f6; background: rgba(59,130,246,0.08); }
                .ocr-table input.missing { border-color: rgba(239,68,68,0.5); }
                .ocr-rate { font-size: 11px; color: #6b7280; white-space: nowrap; text-align: right; }
                .ocr-status { font-size: 15px; text-align: center; width: 34px; }
                .ocr-table-wrap { overflow-x: auto; }
            }

            .ocr-summary { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
                border-radius: 12px; padding: 12px 14px; }
            .ocr-summary-row { display: flex; justify-content: space-between; gap: 10px; font-size: 13px; padding: 3px 0; }
            .ocr-summary-row strong { font-variant-numeric: tabular-nums; }
            .ocr-badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
                border-radius: 999px; font-size: 12px; font-weight: 700; }
            .ocr-badge.ok   { background: rgba(34,197,94,0.15); color: #22c55e; }
            .ocr-badge.warn { background: rgba(234,179,8,0.15); color: #eab308; }
            .ocr-badge.fail { background: rgba(239,68,68,0.15); color: #ef4444; }

            .ocr-warn-list { list-style: none; margin: 0; padding: 0; }
            .ocr-warn-list li { display: flex; gap: 8px; font-size: 12px; color: #fbbf24;
                background: rgba(234,179,8,0.08); border: 1px solid rgba(234,179,8,0.25);
                border-radius: 8px; padding: 7px 10px; margin-bottom: 6px; line-height: 1.35; }
            .ocr-warn-list li ion-icon { flex: 0 0 auto; font-size: 14px; margin-top: 1px; }

            .ocr-raw-toggle { width: 100%; display: flex; align-items: center; justify-content: space-between;
                background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
                color: #9ca3af; border-radius: 10px; padding: 9px 12px; font-size: 12px; font-weight: 600;
                cursor: pointer; }
            .ocr-raw-pre { display: none; margin: 8px 0 0; padding: 12px; background: #0b0f19;
                border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; font-size: 11px;
                line-height: 1.5; color: #9ca3af; white-space: pre-wrap; word-break: break-word;
                max-height: 240px; overflow: auto; font-family: ui-monospace, "SF Mono", Menlo, monospace; }
            .ocr-raw-pre.open { display: block; }

            .ocr-review-close { background: none; border: none; color: #9ca3af; cursor: pointer;
                font-size: 22px; line-height: 1; padding: 4px; flex: 0 0 auto; }
            .ocr-review-close:hover { color: #fff; }

            .ocr-review-body .form-row { display: flex; flex-direction: row; flex-wrap: wrap; gap: 8px; }
            .ocr-review-body .form-group { flex: 1 1 140px; min-width: 0; box-sizing: border-box; }
            .ocr-review-body .form-group label { display: block; font-size: 10px; color: #9ca3af;
                margin-bottom: 4px; text-transform: uppercase; letter-spacing: .3px; }
            .ocr-review-body .form-group input { width: 100%; box-sizing: border-box;
                background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12);
                border-radius: 8px; color: #e5e7eb; padding: 7px 8px; font-size: 13px; }
            .ocr-review-body .form-group input:focus { outline: none; border-color: #3b82f6; }

            @media (max-width: 560px) {
                .entry-modal-body .form-row { flex-direction: column; }
                .entry-modal-body .form-group { flex: 1 1 100%; }
                .entry-modal-body .form-group label { font-size: 12px; }
                .entry-modal-body .auto-hint { font-size: 10px; }
                .service-btn { padding: 7px 10px; font-size: 12px; }
            }
        `;
        document.head.appendChild(s);
    }

    // ============================================
    // 4. HTML
    // ============================================
    function getEntryModalHTML() {
        return `
<div id="entry-modal-overlay" class="entry-modal-overlay">
    <div class="entry-modal" role="dialog" aria-modal="true">
        <div class="entry-modal-header">
            <div class="entry-modal-handle"></div>
            <h3 class="entry-modal-title">
                <span class="entry-icon-badge entry-icon-blue"><ion-icon name="calendar-outline"></ion-icon></span>
                Ввод данных за день
            </h3>
            <button class="entry-modal-close" type="button" onclick="closeEntryModal()" aria-label="Закрыть">
                <ion-icon name="close-outline"></ion-icon>
            </button>
        </div>
        <div class="entry-modal-body">
            <div class="service-selector">
                <div class="service-selector-label">
                    <ion-icon name="apps-outline"></ion-icon> Сервис доставки
                </div>
                <div class="service-buttons" id="service-buttons"></div>
                <div class="service-description" id="service-description"></div>
            </div>

            <div class="ocr-row">
                <button type="button" class="ocr-btn" id="ocr-btn" onclick="openOcrPicker()">
                    <ion-icon name="images-outline"></ion-icon>
                    <span>Выбрать скриншот из галереи</span>
                </button>
            </div>

            <div id="editing-notice" class="editing-notice" style="display:none;">
                <span class="entry-icon-badge entry-icon-orange"><ion-icon name="create-outline"></ion-icon></span>
                Режим редактирования.
                <button type="button" class="btn btn-secondary btn-small" onclick="recalcCurrentByTariff()">
                    <ion-icon name="calculator-outline" class="btn-icon-small"></ion-icon> Пересчитать
                </button>
                <button type="button" class="btn btn-danger btn-small" onclick="cancelEdit()">
                    <ion-icon name="close-circle-outline" class="btn-icon-small"></ion-icon> Отменить
                </button>
            </div>
            <div class="current-tariffs-info">
                <h3>
                    <span class="entry-icon-badge entry-icon-blue entry-icon-sm"><ion-icon name="pricetag-outline"></ion-icon></span>
                    ТАРИФЫ НА <span id="tariff-date-display">сегодня</span>
                </h3>
                <div class="tariff-badges" id="tariff-badges"></div>
            </div>
            <form id="daily-form" onsubmit="return false;">
                <div class="entry-card">
                    <div class="entry-card-title">
                        <span class="entry-icon-badge entry-icon-blue entry-icon-sm"><ion-icon name="time-outline"></ion-icon></span>
                        Время и график
                    </div>
                    <div class="entry-card-body">
                        <div class="form-row form-row-3">
                            <div class="form-group">
                                <label><span class="entry-icon-badge entry-icon-blue entry-icon-sm"><ion-icon name="calendar-outline"></ion-icon></span> Дата *</label>
                                <input type="date" id="date" required>
                            </div>
                            <div class="form-group">
                                <label><span class="entry-icon-badge entry-icon-blue entry-icon-sm"><ion-icon name="calendar-number-outline"></ion-icon></span> День недели</label>
                                <input type="text" id="weekday" readonly class="weekday-display">
                            </div>
                            <div class="form-group">
                                <label><span class="entry-icon-badge entry-icon-yellow entry-icon-sm"><ion-icon name="time-outline"></ion-icon></span> Часы</label>
                                <input type="number" id="hours" step="0.1" min="0" placeholder="Например: 8.5">
                            </div>
                        </div>
                    </div>
                </div>
                <div class="entry-card">
                    <div class="entry-card-title">
                        <span class="entry-icon-badge entry-icon-green entry-icon-sm"><ion-icon name="cube-outline"></ion-icon></span>
                        Выработки
                    </div>
                    <div class="entry-card-body" id="production-fields"></div>
                </div>
                <div class="entry-card">
                    <div class="entry-card-title">
                        <span class="entry-icon-badge entry-icon-yellow entry-icon-sm"><ion-icon name="gift-outline"></ion-icon></span>
                        Доплаты и бонусы
                    </div>
                    <div class="entry-card-body" id="bonus-fields"></div>
                </div>
                <div class="entry-card">
                    <div class="entry-card-title">
                        <span class="entry-icon-badge entry-icon-red entry-icon-sm"><ion-icon name="wallet-outline"></ion-icon></span>
                        Расходы
                    </div>
                    <div class="entry-card-body" id="expense-fields"></div>
                </div>
                <div class="entry-card">
                    <div class="entry-card-title">
                        <span class="entry-icon-badge entry-icon-purple entry-icon-sm"><ion-icon name="options-outline"></ion-icon></span>
                        Дополнительно
                    </div>
                    <div class="entry-card-body">
                        <div class="form-row">
                            <div class="form-group">
                                <label><span class="entry-icon-badge entry-icon-purple entry-icon-sm"><ion-icon name="list-outline"></ion-icon></span> Тип записи</label>
                                <select id="record-type">
                                    <option value="work">Рабочий день</option>
                                    <option value="bonus">Бонус</option>
                                    <option value="expense">Только расход</option>
                                </select>
                            </div>
                            <div class="form-group">
                                <label><span class="entry-icon-badge entry-icon-yellow entry-icon-sm"><ion-icon name="calendar-number-outline"></ion-icon></span> Период бонуса</label>
                                <input type="text" id="bonus-period" placeholder="Например: Июль 2024">
                            </div>
                        </div>
                    </div>
                </div>
            </form>
        </div>
        <div class="entry-modal-footer">
            <button type="button" class="btn btn-secondary btn-clear" onclick="clearEntryForm()">
                <span class="entry-icon-badge entry-icon-red entry-icon-sm"><ion-icon name="trash-outline"></ion-icon></span> Очистить
            </button>
            <button type="button" class="btn btn-success" onclick="submitEntryForm()">
                <span class="entry-icon-badge entry-icon-green entry-icon-sm"><ion-icon name="save-outline"></ion-icon></span> Сохранить
            </button>
        </div>
    </div>
</div>`;
    }

    // ============================================
    // 5. РЕНДЕР
    // ============================================
    function hexToRgba(hex, a) {
        const n = parseInt(hex.slice(1), 16);
        return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }

    function renderServiceButtons() {
        const c = document.getElementById('service-buttons');
        const d = document.getElementById('service-description');
        if (!c) return;
        c.innerHTML = '';
        Object.values(DELIVERY_SERVICES).forEach(svc => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'service-btn' + (svc.id === currentService ? ' active' : '');
            b.dataset.service = svc.id;
            b.style.setProperty('--sc', svc.color);
            b.style.setProperty('--sc-bg', hexToRgba(svc.color, 0.15));
            b.innerHTML = `<ion-icon name="${svc.icon}"></ion-icon><span>${svc.shortName}</span>`;
            b.addEventListener('click', () => switchService(svc.id));
            c.appendChild(b);
        });
        if (d) {
            const svc = DELIVERY_SERVICES[currentService];
            d.textContent = svc.description;
            d.style.color = svc.color;
        }
    }

    function renderProductionFields() {
        const c = document.getElementById('production-fields');
        if (!c) return;
        const svc = DELIVERY_SERVICES[currentService];
        c.innerHTML = '';
        svc.fields.production.forEach(key => {
            const def = FIELD_DEFS[key];
            if (!def) return;
            if (autoCalcState[key] === undefined) autoCalcState[key] = true;
            const step = (key === 'distance' || key === 'weight') ? 'step="0.001"' : 'step="1"';
            const toggle = def.toggleable ? `
                <button type="button" class="btn-auto-toggle ${autoCalcState[key] ? '' : 'manual-mode'}" onclick="toggleAutoCalc('${key}')"><ion-icon name="sync-outline"></ion-icon></button>
                <span class="auto-hint">${autoCalcState[key] ? 'автоматически' : 'ручной ввод'}</span>` : '';
            const row = document.createElement('div');
            row.className = 'form-row';
            row.innerHTML = `
                <div class="form-group">
                    <label><span class="entry-icon-badge entry-icon-${def.color} entry-icon-sm"><ion-icon name="${def.icon}"></ion-icon></span> ${def.label}</label>
                    <input type="number" id="${def.qtyId}" ${step} min="0" placeholder="0" oninput="autoCalc('${key}')">
                </div>
                <div class="form-group">
                    <label>
                        <span class="entry-icon-badge entry-icon-${def.color} entry-icon-sm"><ion-icon name="cash-outline"></ion-icon></span>
                        ${def.label.replace(/\s*\(.*\)/, '')} (₽) ${toggle}
                    </label>
                    <input type="number" id="${def.priceId}" step="0.01" min="0" placeholder="0.00"
                        class="${autoCalcState[key] ? '' : 'manual-edit'}"
                        ${def.toggleable ? `oninput="markManualEdit('${key}')"` : 'readonly'}>
                </div>`;
            c.appendChild(row);
        });
    }

    function renderBonusFields() {
        const c = document.getElementById('bonus-fields');
        if (!c) return;
        const svc = DELIVERY_SERVICES[currentService];
        c.innerHTML = '';
        const list = svc.fields.bonuses;
        for (let i = 0; i < list.length; i += 2) {
            const row = document.createElement('div');
            row.className = 'form-row';
            [list[i], list[i + 1]].forEach(key => {
                if (!key) return;
                const def = BONUS_DEFS[key];
                if (!def) return;
                const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
                const g = document.createElement('div');
                g.className = 'form-group';
                g.innerHTML = `
                    <label><span class="entry-icon-badge entry-icon-${def.color} entry-icon-sm"><ion-icon name="${def.icon}"></ion-icon></span> ${def.label}</label>
                    <input type="number" id="${id}" step="0.01" min="0" placeholder="0.00" data-field-key="${key}">`;
                row.appendChild(g);
            });
            c.appendChild(row);
        }
    }

    function renderExpenseFields() {
        const c = document.getElementById('expense-fields');
        if (!c) return;
        const svc = DELIVERY_SERVICES[currentService];
        c.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'form-row';
        svc.fields.expenses.forEach(key => {
            const def = EXPENSE_DEFS[key];
            if (!def) return;
            const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
            const g = document.createElement('div');
            g.className = 'form-group';
            g.innerHTML = `
                <label><span class="entry-icon-badge entry-icon-${def.color} entry-icon-sm"><ion-icon name="${def.icon}"></ion-icon></span> ${def.label}</label>
                <input type="number" id="${id}" step="0.01" min="0" placeholder="0.00" data-field-key="${key}">`;
            row.appendChild(g);
        });
        c.appendChild(row);
    }

    function renderTariffBadges() {
        const c = document.getElementById('tariff-badges');
        if (!c) return;
        const svc = DELIVERY_SERVICES[currentService];
        const labels = { pickup: 'Забор', delivery: 'Выдача', km: 'Км', weight: 'Вес', order: 'Заказ' };
        c.innerHTML = '';
        svc.tariffs.forEach(key => {
            const unit = key === 'km' ? '₽/км' : (key === 'weight' ? '₽/кг' : (key === 'order' ? '₽/заказ' : '₽/шт'));
            const b = document.createElement('div');
            b.className = `tariff-badge tariff-${key}`;
            b.innerHTML = `${labels[key] || key}: <strong id="t-${key}">—</strong> ${unit}`;
            c.appendChild(b);
        });
    }

    // ============================================
    // 6. ПЕРЕКЛЮЧЕНИЕ СЕРВИСА
    // ============================================
    function switchService(serviceId) {
        if (!DELIVERY_SERVICES[serviceId]) return;
        currentService = serviceId;
        try { localStorage.setItem('currentDeliveryService', serviceId); } catch (e) {}
        window.currentDeliveryService = serviceId;
        renderServiceButtons();
        renderProductionFields();
        renderBonusFields();
        renderExpenseFields();
        renderTariffBadges();
        updateTariffDisplay();
    }

    // ============================================
    // 7. ТАРИФЫ И ДАТА
    // ============================================
    function getTariff(dateStr) {
        if (typeof window.getTariffForDate === 'function') {
            return window.getTariffForDate(dateStr, currentService);
        }
        const tariffs = window.tariffs || [];
        const serviceTariffs = tariffs.filter(t => (t.service || 'x5') === currentService);
        if (serviceTariffs.length === 0) return null;
        const sorted = [...serviceTariffs].sort((a, b) => new Date(b.date) - new Date(a.date));
        if (!dateStr) return sorted[0];
        for (const t of sorted) if (t.date <= dateStr) return t;
        return null;
    }

    function updateWeekday() {
        const dateEl = document.getElementById('date');
        const weekdayEl = document.getElementById('weekday');
        if (!dateEl || !weekdayEl) return;
        const val = dateEl.value;
        if (!val) { weekdayEl.value = ''; return; }
        const days = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
        weekdayEl.value = days[new Date(val).getDay()];
    }

    function updateTariffDisplay() {
        const dateEl = document.getElementById('date');
        const display = document.getElementById('tariff-date-display');
        if (!dateEl || !display) return;
        display.textContent = dateEl.value || 'сегодня';

        const t = getTariff(dateEl.value);
        const svc = DELIVERY_SERVICES[currentService];

        if (!t) {
            display.textContent = '— НЕТ ТАРИФА —';
            display.style.color = '#ef4444';
            svc.tariffs.forEach(key => {
                const el = document.getElementById('t-' + key);
                if (el) {
                    el.textContent = '—';
                    el.style.color = '#ef4444';
                }
                const badge = el?.closest('.tariff-badge');
                if (badge) badge.classList.add('no-tariff');
            });
            return;
        }

        display.style.color = '';
        svc.tariffs.forEach(key => {
            const el = document.getElementById('t-' + key);
            if (el) {
                el.textContent = t[key] ?? '—';
                el.style.color = '';
            }
            const badge = el?.closest('.tariff-badge');
            if (badge) badge.classList.remove('no-tariff');
        });
    }

    function onDateChange() {
        updateWeekday();
        updateTariffDisplay();
    }

    // ============================================
    // 8. АВТО-РАСЧЁТ
    // ============================================
    function autoCalc(type) {
        if (autoCalcState[type] === false) return;
        const dateEl = document.getElementById('date');
        const def = FIELD_DEFS[type];
        if (!def) return;
        const qtyEl = document.getElementById(def.qtyId);
        const priceEl = document.getElementById(def.priceId);
        if (!qtyEl || !priceEl) return;

        const tariff = getTariff(dateEl ? dateEl.value : '');
        if (!tariff) {
            if (qtyEl.value) {
                priceEl.value = '';
            }
            return;
        }

        if (!qtyEl.value) { priceEl.value = ''; return; }
        const qty = parseFloat(qtyEl.value);
        if (isNaN(qty) || qty <= 0) { priceEl.value = ''; return; }
        const rate = tariff[def.tariffKey];
        if (rate == null) { priceEl.value = ''; return; }
        priceEl.value = Math.round(qty * rate * 100) / 100;
    }

    function toggleAutoCalc(field) {
        autoCalcState[field] = !autoCalcState[field];
        const def = FIELD_DEFS[field];
        if (!def) return;
        const btn = document.querySelector(`[onclick="toggleAutoCalc('${field}')"]`);
        const input = document.getElementById(def.priceId);
        const hint = input ? input.closest('.form-group').querySelector('.auto-hint') : null;
        const camel = def.priceId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        const editingId = window.editingId;
        if (autoCalcState[field]) {
            if (btn) btn.classList.remove('manual-mode');
            if (input) { input.classList.remove('manual-edit'); input.setAttribute('readonly', true); }
            if (hint) hint.textContent = 'автоматически';
            if (editingId) {
                const idx = (window.records || []).findIndex(r => r.id === editingId);
                if (idx !== -1 && window.records[idx].manualEdits) {
                    window.records[idx].manualEdits = window.records[idx].manualEdits.filter(f => f !== camel);
                }
            }
            autoCalc(field);
        } else {
            if (btn) btn.classList.add('manual-mode');
            if (input) { input.classList.add('manual-edit'); input.removeAttribute('readonly'); }
            if (hint) hint.textContent = 'ручной ввод';
            if (editingId) {
                const idx = (window.records || []).findIndex(r => r.id === editingId);
                if (idx !== -1) {
                    if (!window.records[idx].manualEdits) window.records[idx].manualEdits = [];
                    if (!window.records[idx].manualEdits.includes(camel)) window.records[idx].manualEdits.push(camel);
                }
            }
        }
    }

    function markManualEdit(field) {
        if (autoCalcState[field] !== false) toggleAutoCalc(field);
    }

    // ============================================
    // 9. СБОР ДАННЫХ
    // ============================================
    function collectFormData() {
        const svc = DELIVERY_SERVICES[currentService];
        const data = {
            service: currentService,
            date: document.getElementById('date')?.value || '',
            hours: parseFloat(document.getElementById('hours')?.value) || 0,
            recordType: document.getElementById('record-type')?.value || 'work',
            bonusPeriod: document.getElementById('bonus-period')?.value || ''
        };
        svc.fields.production.forEach(key => {
            const def = FIELD_DEFS[key];
            if (!def) return;
            const q = def.qtyId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            const p = def.priceId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            data[q] = parseFloat(document.getElementById(def.qtyId)?.value) || 0;
            data[p] = parseFloat(document.getElementById(def.priceId)?.value) || 0;
        });
        svc.fields.bonuses.forEach(key => {
            const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
            data[key] = parseFloat(document.getElementById(id)?.value) || 0;
        });
        svc.fields.expenses.forEach(key => {
            const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
            data[key] = parseFloat(document.getElementById(id)?.value) || 0;
        });
        return data;
    }

    // ============================================
    // 10. ПЕРЕСЧЁТ ПО ТАРИФУ
    // ============================================
    function recalcCurrentByTariff() {
        const editingId = window.editingId;
        if (!editingId) {
            alert('⚠️ Работает только при редактировании записи.');
            return;
        }
        const dateEl = document.getElementById('date');
        const tariff = getTariff(dateEl ? dateEl.value : '');
        if (!tariff) {
            alert('❌ Нет тарифа на эту дату для сервиса "' + DELIVERY_SERVICES[currentService].name + '".\nСначала добавьте тариф в настройках.');
            return;
        }
        DELIVERY_SERVICES[currentService].fields.production.forEach(key => {
            const def = FIELD_DEFS[key];
            if (!def) return;
            const qty = parseFloat(document.getElementById(def.qtyId)?.value) || 0;
            const rate = tariff[def.tariffKey];
            if (rate == null) return;
            const priceEl = document.getElementById(def.priceId);
            if (priceEl) priceEl.value = qty > 0 ? Math.round(qty * rate * 100) / 100 : '';
        });
        const records = window.records || [];
        const idx = records.findIndex(r => r.id === editingId);
        if (idx !== -1) {
            const upd = collectFormData();
            upd.id = editingId;
            if (records[idx].manualEdits) upd.manualEdits = records[idx].manualEdits;
            window.records[idx] = upd;
            if (typeof window.normalizeRecord === 'function') window.records[idx] = window.normalizeRecord(window.records[idx]);
            if (typeof window.saveData === 'function') window.saveData();
            if (typeof window.saveRecordToFirebase === 'function' && window.currentUser) window.saveRecordToFirebase(window.records[idx]);
            if (typeof window.renderTable === 'function') window.renderTable();
        }
        alert('✅ Пересчитано по тарифу на ' + (dateEl ? dateEl.value : ''));
    }

    // ============================================
    // 11. МОДАЛКА
    // ============================================
    function cancelEdit() {
        window.editingId = null;
        const en = document.getElementById('editing-notice');
        if (en) en.style.display = 'none';
    }

    function clearForm() {
        resetEntryForm();
    }

    function resetEntryForm() {
        window.editingId = null;
        Object.keys(FIELD_DEFS).forEach(k => { autoCalcState[k] = true; });
        const form = document.getElementById('daily-form');
        if (form) form.reset();
        const dateEl = document.getElementById('date');
        if (dateEl) dateEl.valueAsDate = new Date();
        const rt = document.getElementById('record-type');
        if (rt) rt.value = 'work';
        const en = document.getElementById('editing-notice');
        if (en) en.style.display = 'none';
        onDateChange();
    }

    function fillFormFromRecord(id) {
        const records = window.records || [];
        const rec = records.find(r => r.id === id);
        if (!rec) return;
        window.editingId = id;
        switchService(rec.service || 'x5');

        const set = (elId, val) => {
        const el = document.getElementById(elId);
        if (el) {
            // Если значение равно 0, null или пустой строке — оставляем поле пустым
            if (val === 0 || val === '0' || val == null || val === '') {
                el.value = '';
            } else {
                el.value = val;
            }
        }
    };
        set('date', rec.date);
        set('hours', rec.hours);
        set('record-type', rec.recordType || 'work');
        set('bonus-period', rec.bonusPeriod);

        const svc = DELIVERY_SERVICES[currentService];
        svc.fields.production.forEach(key => {
            const def = FIELD_DEFS[key];
            if (!def) return;
            const q = def.qtyId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            const p = def.priceId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            set(def.qtyId, rec[q] ?? rec[def.qtyId]);
            set(def.priceId, rec[p] ?? rec[def.priceId]);
            if (def.toggleable) {
                const manual = rec.manualEdits && rec.manualEdits.includes(p);
                autoCalcState[key] = !manual;
                const btn = document.querySelector(`[onclick="toggleAutoCalc('${key}')"]`);
                const input = document.getElementById(def.priceId);
                const hint = input ? input.closest('.form-group').querySelector('.auto-hint') : null;
                if (manual) {
                    if (btn) btn.classList.add('manual-mode');
                    if (input) { input.classList.add('manual-edit'); input.removeAttribute('readonly'); }
                    if (hint) hint.textContent = 'ручной ввод';
                } else {
                    if (btn) btn.classList.remove('manual-mode');
                    if (input) { input.classList.remove('manual-edit'); input.setAttribute('readonly', true); }
                    if (hint) hint.textContent = 'автоматически';
                }
            }
        });
        svc.fields.bonuses.forEach(key => {
            const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
            set(id, rec[key]);
        });
        svc.fields.expenses.forEach(key => {
            const id = key.replace(/([A-Z])/g, '-$1').toLowerCase().replace(/^-/, '');
            set(id, rec[key]);
        });

        updateWeekday();
        updateTariffDisplay();
        const en = document.getElementById('editing-notice');
        if (en) en.style.display = 'flex';
    }

    function attachEntryEventListeners() {
        entryModalOverlay.addEventListener('click', e => {
            if (e.target === entryModalOverlay) closeEntryModal();
        });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                if (ocrReviewOverlay && ocrReviewOverlay.classList.contains('visible')) { cancelOcrReview(); return; }
                if (isModalOpen) closeEntryModal();
            }
        });
        const dateEl = document.getElementById('date');
        if (dateEl) dateEl.addEventListener('change', onDateChange);
    }

    function openEntryModal(editId) {
        console.log('📝 openEntryModal v5.10, editId =', editId);
        injectStyles();
        if (!entryModalOverlay) {
            const wrapper = document.createElement('div');
            wrapper.innerHTML = getEntryModalHTML();
            entryModalOverlay = wrapper.firstElementChild;
            document.body.appendChild(entryModalOverlay);
            attachEntryEventListeners();
        }
        renderServiceButtons();
        renderProductionFields();
        renderBonusFields();
        renderExpenseFields();
        renderTariffBadges();

        if (editId) fillFormFromRecord(editId);
        else resetEntryForm();

        requestAnimationFrame(() => {
            entryModalOverlay.classList.add('visible');
            isModalOpen = true;
            document.body.style.overflow = 'hidden';
            updateTariffDisplay();
        });
    }

    function closeEntryModal() {
        if (!entryModalOverlay || !isModalOpen) return;
        entryModalOverlay.classList.remove('visible');
        isModalOpen = false;
        document.body.style.overflow = '';
        cancelEdit();
    }

    function submitEntryForm() {
        if (typeof window.saveRecord !== 'function') {
            alert('Ошибка: функция сохранения недоступна');
            return;
        }
        try {
            const ok = window.saveRecord({ preventDefault() {} });
            if (ok !== false) closeEntryModal();
        } catch (err) {
            console.error('❌ Ошибка сохранения:', err);
            alert('Ошибка сохранения: ' + err.message);
        }
    }

    function clearEntryForm() {
        clearForm();
    }

    // ============================================
    // 12. OCR: РАСПОЗНАВАНИЕ СКРИНШОТА
    // ============================================
    let ocrWorker = null;
    let ocrBusy = false;
    let activeOcrOverlay = null;

    const MONTHS_RU = {
        'янв': 1, 'фев': 2, 'мар': 3, 'апр': 4, 'май': 5, 'мая': 5,
        'июн': 6, 'июл': 7, 'авг': 8, 'сен': 9, 'окт': 10, 'ноя': 11, 'дек': 12
    };

    function normalizeNumber(str) {
        if (!str) return 0;
        return parseFloat(String(str).replace(/\s/g, '').replace(',', '.')) || 0;
    }

    function parseDateRu(text) {
        const m1 = text.match(/(\d{1,2})\s+([а-яё]{3,})\.?\s+(\d{4})/i);
        if (m1) {
            const day = parseInt(m1[1]);
            const monKey = m1[2].toLowerCase().slice(0, 3);
            const month = MONTHS_RU[monKey];
            const year = parseInt(m1[3]);
            if (month) {
                return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            }
        }
        const m2 = text.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/);
        if (m2) {
            return `${m2[3]}-${m2[2].padStart(2, '0')}-${m2[1].padStart(2, '0')}`;
        }
        return null;
    }

    function parseHours(text) {
        const m = text.match(/(\d+)\s*ч\s*(\d+)\s*мин/i);
        if (m) {
            const h = parseInt(m[1]);
            const min = parseInt(m[2]);
            return Math.round((h + min / 60) * 100) / 100;
        }
        const m2 = text.match(/(\d+[.,]?\d*)\s*ч/i);
        if (m2) return normalizeNumber(m2[1]);
        return null;
    }

    function extractNumbers(str) {
        if (!str) return [];
        return (String(str).match(/\d+(?:[.,]\d+)?/g) || [])
            .map(n => parseFloat(n.replace(',', '.')))
            .filter(n => !isNaN(n));
    }

    function mergeOrphanLines(text) {
        const raw = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const merged = [];
        for (let i = 0; i < raw.length; i++) {
            let line = raw[i];
            const isAmountOnly = /^[\d\s.,\u00A0]+(₽|руб\.?|р\.)?$/i.test(line);
            if (isAmountOnly && merged.length > 0) {
                merged[merged.length - 1] += ' ' + line;
            } else {
                if (i < raw.length - 1 && /[\d,.]$/.test(line) && /^\d/.test(raw[i + 1])) {
                    line += ' ' + raw[i + 1];
                    i++;
                }
                merged.push(line);
            }
        }
        return merged;
    }

    const X5_LABELS = {
        pickup: 'Заказы X5', delivery: 'Доставка клиенту', distance: 'Расстояние',
        weight: 'Вес', loadPay: 'Нагрузка', rating: 'Рейтинг', tips: 'Чаевые'
    };

    function parseX5Screenshot(text) {
        const result = {
            date: parseDateRu(text),
            hours: parseHours(text),
            pickup: null,
            delivery: null,
            distance: null,
            weight: null,
            loadPay: null,
            rating: null,
            tips: null,
            service: 'x5',
            warnings: [],
            expectedTotal: null,
            totalCandidates: []
        };

        // ⭐ v5.10 ФИКС: простая регулярка — берёт всё число целиком (6593,39),
        // фильтр правдоподобия >=100 и дедупликация.
        const reTot = /(?:к\s*выплате|слоты)[^\d]{0,30}(\d+(?:[.,]\d+)?)/gi;
        let mT;
        while ((mT = reTot.exec(text)) !== null) {
            const v = parseFloat(mT[1].replace(/ /g, '').replace(',', '.'));
            if (!isNaN(v) && v >= 100 && !result.totalCandidates.includes(v)) {
                result.totalCandidates.push(v);
            }
        }

        const lines = mergeOrphanLines(text);
        const tariff = getTariff(result.date || new Date().toISOString().split('T')[0]);

        for (const line of lines) {
            const l = line.toLowerCase();
            const nums = extractNumbers(l);
            if (nums.length === 0) continue;

            const qty = nums[0];
            const money = nums.length > 1 ? nums[nums.length - 1] : null;

            if (/нагруз/.test(l)) {
                result.loadPay = { qty, money };
            } else if (/рейтинг/.test(l)) {
                result.rating = { qty, money };
            } else if (/чаев/.test(l)) {
                result.tips = { qty: 0, money: money ?? qty };
            } else if (/расстоян|км/.test(l)) {
                result.distance = { qty, money };
            } else if (/вес|кг/.test(l)) {
                result.weight = { qty, money };
            } else if (/доставк|выдач/.test(l)) {
                result.delivery = { qty, money };
            } else if (/заказ|х5|x5|забор/.test(l)) {
                result.pickup = { qty, money };
            }
        }

        // ⭐ v5.10: обработка сумм выработок.
        //   • OCR-сумма правдоподобна (близка к qty×ставка) → оставляем ЕЁ.
        //   • OCR-сумма — мусор или нет → пересчёт по тарифу + ЖЁЛТЫЙ ⚠.
        //   • pickup/delivery (целые): сумма/ставка даёт кол-во — если
        //     отличается от распознанного, исправляем кол-во (1320/60=22).
        const RATE_KEYS = { pickup: 'pickup', delivery: 'delivery', distance: 'km', weight: 'weight' };
        const INT_FIELDS = { pickup: true, delivery: true, distance: false, weight: false };

        if (tariff) {
            for (const key of ['pickup', 'delivery', 'distance', 'weight']) {
                const f = result[key];
                if (!f || !f.qty) continue;
                const rate = tariff[RATE_KEYS[key]];
                if (rate == null || rate <= 0) continue;

                const tariffMoney = Math.round(f.qty * rate * 100) / 100;
                const label = X5_LABELS[key] || key;

                if (f.money != null && f.money > 0) {
                    const tol = Math.max(0.5, tariffMoney * 0.01);
                    if (Math.abs(f.money - tariffMoney) <= tol) {
                        // OCR-сумма правдоподобна — оставляем как есть
                    } else if (INT_FIELDS[key]) {
                        const impliedQty = f.money / rate;
                        if (impliedQty >= 1 && Math.abs(impliedQty - f.qty) > 0.5) {
                            f.qty = Math.round(impliedQty);
                            f.money = Math.round(f.qty * rate * 100) / 100;
                            result.warnings.push(`${label}: кол-во исправлено по сумме ${f.money} ₽ → ${f.qty}`);
                        } else {
                            f.money = tariffMoney;
                            f.recomputed = true;
                            result.warnings.push(`${label}: сумма ${f.money} ₽ рассчитана по тарифу (OCR прочитал сумму неверно) — сверьте со скриншотом`);
                        }
                    } else {
                        f.money = tariffMoney;
                        f.recomputed = true;
                        result.warnings.push(`${label}: сумма ${f.money} ₽ рассчитана по тарифу (OCR прочитал сумму неверно) — сверьте со скриншотом`);
                    }
                } else {
                    f.money = tariffMoney;
                    if (!INT_FIELDS[key]) {
                        f.recomputed = true;
                        result.warnings.push(`${label}: сумма не распознана — рассчитана по тарифу ${f.money} ₽, сверьте со скриншотом`);
                    }
                }
            }
        } else {
            result.warnings.push('Нет тарифа на эту дату — суммы выработок взяты из OCR, проверьте их');
        }

        if (result.loadPay && result.loadPay.money == null) result.warnings.push('Нагрузка: сумма не распознана — введите вручную');
        if (result.rating && result.rating.money == null) result.warnings.push('Рейтинг: сумма не распознана — введите вручную');

        // ⭐ v5.10: выбор «К выплате» из кандидатов по совпадению с суммой
        if (result.totalCandidates.length) {
            const sum = ['pickup', 'delivery', 'distance', 'weight', 'loadPay', 'rating', 'tips']
                .reduce((acc, k) => acc + (result[k] && result[k].money != null ? result[k].money : 0), 0);
            if (sum > 0) {
                result.expectedTotal = result.totalCandidates.reduce(
                    (best, c) => Math.abs(c - sum) < Math.abs(best - sum) ? c : best
                );
            } else {
                result.expectedTotal = result.totalCandidates[0];
            }
        }

        if (result.expectedTotal) {
            const sum = ['pickup', 'delivery', 'distance', 'weight', 'loadPay', 'rating', 'tips']
                .reduce((acc, k) => acc + (result[k] && result[k].money != null ? result[k].money : 0), 0);
            const diff = Math.abs(sum - result.expectedTotal);
            if (diff > 1) {
                result.warnings.push(`Итог не сходится: сумма ${sum.toFixed(2)} ₽ vs «К выплате» ${result.expectedTotal} ₽ (разница ${diff.toFixed(2)} ₽) — проверьте поля`);
            }
        }

        return result;
    }

    function applyParsedData(parsed) {
        switchService('x5');

        if (parsed.date) {
            const dateEl = document.getElementById('date');
            if (dateEl) dateEl.value = parsed.date;
            updateWeekday();
        }
        if (parsed.hours) {
            const hoursEl = document.getElementById('hours');
            if (hoursEl) hoursEl.value = parsed.hours;
        }

        const applyProduction = (parsedField, defKey) => {
            if (!parsed[parsedField]) return;
            const def = FIELD_DEFS[defKey];
            if (!def) return;
            const qtyEl = document.getElementById(def.qtyId);
            const priceEl = document.getElementById(def.priceId);

            if (qtyEl && parsed[parsedField].qty != null && parsed[parsedField].qty !== '') {
                qtyEl.value = parsed[parsedField].qty;
            }
            if (priceEl && parsed[parsedField].money != null && parsed[parsedField].money !== '') {
                priceEl.value = parsed[parsedField].money;
                priceEl.classList.add('manual-edit');
                priceEl.removeAttribute('readonly');
                autoCalcState[defKey] = false;
                const btn = document.querySelector(`[onclick="toggleAutoCalc('${defKey}')"]`);
                if (btn) btn.classList.add('manual-mode');
                const hint = priceEl.closest('.form-group')?.querySelector('.auto-hint');
                if (hint) hint.textContent = 'из скриншота';
            }
        };

        applyProduction('pickup', 'pickup');
        applyProduction('delivery', 'delivery');
        applyProduction('distance', 'distance');
        applyProduction('weight', 'weight');

        if (parsed.loadPay && parsed.loadPay.money != null) {
            const el = document.getElementById('load-pay');
            if (el) el.value = parsed.loadPay.money;
        }
        if (parsed.rating && parsed.rating.money != null) {
            const el = document.getElementById('rating');
            if (el) el.value = parsed.rating.money;
        }
        if (parsed.tips && parsed.tips.money != null) {
            const el = document.getElementById('tips');
            if (el) el.value = parsed.tips.money;
        }

        const filled = [];
        if (parsed.date) filled.push('дата');
        if (parsed.hours) filled.push('часы');
        if (parsed.pickup) filled.push('заказы X5');
        if (parsed.delivery) filled.push('доставка');
        if (parsed.distance) filled.push('расстояние');
        if (parsed.weight) filled.push('вес');
        if (parsed.loadPay && parsed.loadPay.money != null) filled.push('нагрузка');
        if (parsed.rating && parsed.rating.money != null) filled.push('рейтинг');
        if (parsed.tips && parsed.tips.money != null) filled.push('чаевые');

        let msg = `✅ Данные применены: ${filled.join(', ') || 'ничего'}`;
        if (typeof window.showToast === 'function') window.showToast(msg);
    }

    // ============================================
    // 12b. OCR REVIEW MODAL
    // ============================================
    let ocrReviewOverlay = null;
    let reviewState = null;
    let reviewRawText = '';
    let reviewTariff = null;

    const REVIEW_FIELDS = [
        { key: 'pickup',   kind: 'production', label: 'Заказы X5 (забор)', icon: 'arrow-down-circle-outline', color: 'green',  tariffKey: 'pickup',   int: true  },
        { key: 'delivery', kind: 'production', label: 'Доставка клиенту',  icon: 'arrow-up-circle-outline',   color: 'blue',   tariffKey: 'delivery', int: true  },
        { key: 'distance', kind: 'production', label: 'Расстояние (км)',   icon: 'navigate-outline',          color: 'cyan',   tariffKey: 'km',       int: false },
        { key: 'weight',   kind: 'production', label: 'Вес (кг)',          icon: 'scale-outline',             color: 'purple', tariffKey: 'weight',   int: false },
        { key: 'loadPay',  kind: 'bonus',      label: 'Нагрузка',          icon: 'layers-outline',            color: 'orange' },
        { key: 'rating',   kind: 'bonus',      label: 'Рейтинг',           icon: 'trophy-outline',            color: 'yellow' },
        { key: 'tips',     kind: 'bonus',      label: 'Чаевые',            icon: 'cash-outline',              color: 'green' }
    ];

    function fieldStatus(meta) {
        const f = reviewState[meta.key];
        if (!f) return { icon: 'close-circle', color: '#ef4444', title: 'не распознано' };
        if (f.recomputed) return { icon: 'alert-circle', color: '#eab308', title: 'сумма рассчитана по тарифу — сверьте со скриншотом' };
        if (meta.kind === 'production') {
            if (f.qty == null) return { icon: 'alert-circle', color: '#eab308', title: 'нет кол-ва' };
            if (f.money == null) return { icon: 'alert-circle', color: '#eab308', title: 'нет суммы' };
            return { icon: 'checkmark-circle', color: '#22c55e', title: 'ok' };
        }
        if (f.money == null) return { icon: 'alert-circle', color: '#eab308', title: 'нет суммы' };
        return { icon: 'checkmark-circle', color: '#22c55e', title: 'ok' };
    }

    function fmt(v) {
        if (v == null || v === '') return '';
        return String(v).replace('.', ',');
    }

    function buildReviewHTML() {
        const cards = REVIEW_FIELDS.map(meta => {
            const f = reviewState[meta.key] || {};
            const st = fieldStatus(meta);
            const rate = meta.tariffKey && reviewTariff ? reviewTariff[meta.tariffKey] : null;
            const rateTxt = rate != null ?
                `${fmt(rate)} ₽/${meta.int ? 'шт' : (meta.tariffKey === 'km' ? 'км' : 'кг')}` :
                '—';
            const isBonus = meta.kind === 'bonus';

            const cardHTML = `
                <div class="ocr-card ${isBonus ? 'bonus' : ''}" data-key="${meta.key}">
                    <div class="ocr-card-head">
                        <span class="entry-icon-badge entry-icon-${meta.color} entry-icon-sm">
                            <ion-icon name="${meta.icon}"></ion-icon>
                        </span>
                        <span class="lbl">${meta.label}</span>
                        <span class="rate">${rateTxt}</span>
                        <span class="status" title="${st.title}">
                            <ion-icon name="${st.icon}" style="color:${st.color}"></ion-icon>
                        </span>
                    </div>
                    ${isBonus ? '' : `
                    <div class="ocr-card-row qty-row">
                        <label>Кол-во</label>
                        <input type="text" inputmode="decimal" pattern="[0-9.,]*"
                            id="rv-qty-mob-${meta.key}" value="${fmt(f.qty)}" placeholder="0"
                            oninput="ocrReviewQtyChanged('${meta.key}', 'mob')">
                    </div>`}
                    <div class="ocr-card-row money-row">
                        <label>Сумма ₽</label>
                        <input type="text" inputmode="decimal" pattern="[0-9.,]*"
                            id="rv-money-mob-${meta.key}" class="${f.money == null ? 'missing' : ''}"
                            value="${fmt(f.money)}" placeholder="0.00"
                            oninput="ocrReviewMoneyChanged('${meta.key}', 'mob')">
                    </div>
                </div>`;

            const qtyInput = !isBonus ?
                `<td><input type="text" inputmode="decimal" pattern="[0-9.,]*"
                    id="rv-qty-desk-${meta.key}" value="${fmt(f.qty)}" placeholder="0"
                    oninput="ocrReviewQtyChanged('${meta.key}', 'desk')"></td>` :
                `<td class="ocr-rate" style="text-align:center">—</td>`;

            const moneyInput = `<td><input type="text" inputmode="decimal" pattern="[0-9.,]*"
                id="rv-money-desk-${meta.key}" class="${f.money == null ? 'missing' : ''}"
                value="${fmt(f.money)}" placeholder="0.00"
                oninput="ocrReviewMoneyChanged('${meta.key}', 'desk')"></td>`;

            const trHTML = `
                <tr data-key="${meta.key}">
                    <td><span class="lbl"><span class="entry-icon-badge entry-icon-${meta.color} entry-icon-sm">
                        <ion-icon name="${meta.icon}"></ion-icon></span> ${meta.label}</span></td>
                    ${qtyInput}
                    ${moneyInput}
                    <td class="ocr-rate">${rateTxt}</td>
                    <td class="ocr-status" title="${st.title}">
                        <ion-icon name="${st.icon}" style="color:${st.color}"></ion-icon>
                    </td>
                </tr>`;

            return { cardHTML, trHTML };
        });

        const cardsHTML = cards.map(c => c.cardHTML).join('');
        const rowsHTML = cards.map(c => c.trHTML).join('');

        const warnList = (reviewState.warnings && reviewState.warnings.length) ?
            `<ul class="ocr-warn-list">${reviewState.warnings.map(w =>
                `<li><ion-icon name="warning-outline"></ion-icon><span>${w}</span></li>`).join('')}</ul>` :
            `<div class="ocr-badge ok"><ion-icon name="shield-checkmark-outline"></ion-icon> Предупреждений нет</div>`;

        return `
<div class="ocr-review-header">
    <span class="entry-icon-badge entry-icon-blue"><ion-icon name="scan-outline"></ion-icon></span>
    <h3>Проверка распознавания</h3>
</div>
<div class="ocr-review-body">
    <div class="ocr-sec">
        <div class="ocr-sec-title"><ion-icon name="calendar-outline"></ion-icon> Основное</div>
        <div class="form-row">
            <div class="form-group"><label>Дата</label>
                <input type="date" id="rv-date" value="${reviewState.date || ''}"
                    onchange="ocrReviewDateChanged()"></div>
            <div class="form-group"><label>Часы</label>
                <input type="text" inputmode="decimal" pattern="[0-9.,]*" id="rv-hours"
                    value="${fmt(reviewState.hours)}" placeholder="0"
                    oninput="ocrReviewHoursChanged()"></div>
        </div>
    </div>

    <div class="ocr-sec">
        <div class="ocr-sec-title"><ion-icon name="cube-outline"></ion-icon> Поля со скриншота</div>
        <div class="ocr-cards">${cardsHTML}</div>
        <div class="ocr-table-wrap" style="display:none">
            <table class="ocr-table">
                <thead><tr><th>Поле</th><th>Кол-во</th><th>Сумма (₽)</th><th>Тариф</th><th></th></tr></thead>
                <tbody>${rowsHTML}</tbody>
            </table>
        </div>
    </div>

    <div class="ocr-sec">
        <div class="ocr-sec-title"><ion-icon name="calculator-outline"></ion-icon> Контроль итога</div>
        <div class="ocr-summary" id="rv-summary"></div>
    </div>

    <div class="ocr-sec">
        <div class="ocr-sec-title"><ion-icon name="warning-outline"></ion-icon> Предупреждения</div>
        <div id="rv-warnings">${warnList}</div>
    </div>

    <div class="ocr-sec">
        <button type="button" class="ocr-raw-toggle" onclick="toggleOcrRawText()">
            <span><ion-icon name="document-text-outline"></ion-icon> Исходный текст OCR</span>
            <ion-icon name="chevron-down-outline"></ion-icon>
        </button>
        <pre class="ocr-raw-pre" id="rv-raw"></pre>
    </div>
</div>
<div class="ocr-review-footer">
    <button type="button" class="btn btn-secondary" onclick="cancelOcrReview()">
        <ion-icon name="close-circle-outline" class="btn-icon-small"></ion-icon> Отмена
    </button>
    <button type="button" class="btn btn-success" onclick="applyOcrReview()">
        <ion-icon name="checkmark-done-outline" class="btn-icon-small"></ion-icon> Применить
    </button>
</div>`;
    }

    function updateReviewSummary() {
        const el = document.getElementById('rv-summary');
        if (!el || !reviewState) return;
        const sum = REVIEW_FIELDS.reduce((acc, m) => {
            const f = reviewState[m.key];
            return acc + (f && f.money != null ? f.money : 0);
        }, 0);
        const exp = reviewState.expectedTotal;
        let badge = '';
        if (exp != null) {
            const diff = Math.abs(sum - exp);
            if (diff <= 1) badge = `<span class="ocr-badge ok"><ion-icon name="checkmark-circle-outline"></ion-icon> сходится (Δ ${diff.toFixed(2)} ₽)</span>`;
            else badge = `<span class="ocr-badge fail"><ion-icon name="close-circle-outline"></ion-icon> расхождение ${diff.toFixed(2)} ₽</span>`;
        } else {
            badge = `<span class="ocr-badge warn"><ion-icon name="help-circle-outline"></ion-icon> «К выплате» не распознан</span>`;
        }
        el.innerHTML = `
            <div class="ocr-summary-row"><span>Сумма полей:</span><strong>${sum.toFixed(2)} ₽</strong></div>
            <div class="ocr-summary-row"><span>«К выплате» со скриншота:</span><strong>${exp != null ? exp.toFixed(2) + ' ₽' : '—'}</strong></div>
            <div class="ocr-summary-row"><span>Проверка:</span>${badge}</div>`;
    }

    function refreshRowStatus(meta) {
        const st = fieldStatus(meta);
        const card = document.querySelector(`.ocr-card[data-key="${meta.key}"]`);
        if (card) {
            const statusEl = card.querySelector('.status');
            if (statusEl) {
                statusEl.title = st.title;
                statusEl.innerHTML = `<ion-icon name="${st.icon}" style="color:${st.color}"></ion-icon>`;
            }
            const moneyInput = card.querySelector(`#rv-money-mob-${meta.key}`);
            if (moneyInput) moneyInput.classList.toggle('missing',
                reviewState[meta.key] && reviewState[meta.key].money == null);
        }
        const tr = document.querySelector(`.ocr-table tr[data-key="${meta.key}"]`);
        if (tr) {
            const cell = tr.querySelector('.ocr-status');
            if (cell) {
                cell.title = st.title;
                cell.innerHTML = `<ion-icon name="${st.icon}" style="color:${st.color}"></ion-icon>`;
            }
            const moneyInput = tr.querySelector(`#rv-money-desk-${meta.key}`);
            if (moneyInput) moneyInput.classList.toggle('missing',
                reviewState[meta.key] && reviewState[meta.key].money == null);
        }
    }

    function readNum(id) {
        const el = document.getElementById(id);
        if (!el) return null;
        const raw = String(el.value).replace(/\s/g, '').replace(',', '.');
        if (raw === '') return null;
        const v = parseFloat(raw);
        return isNaN(v) ? null : v;
    }

    // ⭐ v5.10: правка кол-ва НЕ меняет сумму (полная отвязка)
    window.ocrReviewQtyChanged = function (key, type) {
        if (!reviewState) return;
        const meta = REVIEW_FIELDS.find(m => m.key === key);
        if (!meta) return;
        if (!reviewState[key]) reviewState[key] = { qty: null, money: null };

        reviewState[key].qty = readNum(`rv-qty-${type}-${key}`);
        if (reviewState[key].qty != null) reviewState[key].recomputed = false;

        // синхронизируем значение кол-ва во втором (скрытом) инпуте
        const other = type === 'mob' ? 'desk' : 'mob';
        const qEl = document.getElementById(`rv-qty-${other}-${key}`);
        if (qEl && qEl !== document.activeElement) qEl.value = fmt(reviewState[key].qty);

        refreshRowStatus(meta);
        updateReviewSummary();
    };

    // ⭐ v5.10: правка суммы НЕ меняет кол-во (полная отвязка)
    window.ocrReviewMoneyChanged = function (key, type) {
        if (!reviewState) return;
        const meta = REVIEW_FIELDS.find(m => m.key === key);
        if (!meta) return;
        if (!reviewState[key]) reviewState[key] = { qty: null, money: null };

        reviewState[key].money = readNum(`rv-money-${type}-${key}`);
        if (reviewState[key].money != null) reviewState[key].recomputed = false;

        const other = type === 'mob' ? 'desk' : 'mob';
        const mEl = document.getElementById(`rv-money-${other}-${key}`);
        if (mEl && mEl !== document.activeElement) mEl.value = fmt(reviewState[key].money);

        refreshRowStatus(meta);
        updateReviewSummary();
    };

    // ⭐ v5.10: смена даты НЕ затирает ручные/OCR-суммы
    window.ocrReviewDateChanged = function () {
        if (!reviewState) return;
        const el = document.getElementById('rv-date');
        reviewState.date = el ? el.value : null;
        reviewTariff = getTariff(reviewState.date);
        REVIEW_FIELDS.filter(m => m.kind === 'production').forEach(meta => {
            const f = reviewState[meta.key];
            if (!f || f.qty == null) return;
            // пересчитываем только суммы, которые были получены из тарифа
            if (f.money != null && f.recomputed !== true) return;
            const rate = reviewTariff ? reviewTariff[meta.tariffKey] : null;
            if (rate == null) return;
            f.money = Math.round(f.qty * rate * 100) / 100;
            const mElMob = document.getElementById(`rv-money-mob-${meta.key}`);
            const mElDesk = document.getElementById(`rv-money-desk-${meta.key}`);
            if (mElMob) mElMob.value = fmt(f.money);
            if (mElDesk) mElDesk.value = fmt(f.money);
            refreshRowStatus(meta);
        });
        updateReviewSummary();
    };

    window.ocrReviewHoursChanged = function () {
        if (!reviewState) return;
        reviewState.hours = readNum('rv-hours');
    };

    window.toggleOcrRawText = function () {
        const pre = document.getElementById('rv-raw');
        if (!pre) return;
        const open = pre.classList.toggle('open');
        if (open && !pre.textContent) pre.textContent = reviewRawText || '(пусто)';
    };

    function ensureReviewOverlay() {
        if (ocrReviewOverlay) return;
        const ov = document.createElement('div');
        ov.className = 'ocr-review-overlay';
        ov.innerHTML = `<div class="ocr-review-modal" role="dialog" aria-modal="true"></div>`;
        ov.addEventListener('click', e => { if (e.target === ov) cancelOcrReview(); });
        document.body.appendChild(ov);
        ocrReviewOverlay = ov;
    }

    function showOcrReviewModal(parsed, rawText) {
        injectStyles();
        reviewState = parsed;
        reviewRawText = rawText || '';
        reviewTariff = getTariff(parsed.date || new Date().toISOString().split('T')[0]);

        ensureReviewOverlay();
        const modal = ocrReviewOverlay.querySelector('.ocr-review-modal');
        modal.innerHTML = buildReviewHTML();
        updateReviewSummary();

        requestAnimationFrame(() => ocrReviewOverlay.classList.add('visible'));
    }

    window.cancelOcrReview = function () {
        if (!ocrReviewOverlay) return;
        ocrReviewOverlay.classList.remove('visible');
        reviewState = null;
    };

    window.applyOcrReview = function () {
        if (!reviewState) return;
        const dEl = document.getElementById('rv-date');
        if (dEl) reviewState.date = dEl.value || reviewState.date;
        reviewState.hours = readNum('rv-hours');

        applyParsedData(reviewState);
        ocrReviewOverlay.classList.remove('visible');
        reviewState = null;
    };

    function showOcrOverlay() {
        const ov = document.createElement('div');
        ov.id = 'ocr-overlay';
        ov.style.cssText = `
            position: fixed; inset: 0; z-index: 999999;
            background: rgba(0,0,0,0.7);
            backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
            display: flex; align-items: center; justify-content: center;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
        `;
        ov.innerHTML = `
            <div style="background:#1f2937;border-radius:20px;padding:32px 28px;max-width:340px;width:90%;
                        text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.5);color:#fff;">
                <div style="width:48px;height:48px;margin:0 auto 16px;
                    border:4px solid #374151;border-top-color:#3b82f6;border-radius:50%;
                    animation:ocr-spin 1s linear infinite;"></div>
                <div class="ocr-message" style="font-size:16px;font-weight:600;line-height:1.4;white-space:pre-line;">
                    Распознавание скриншота...
                </div>
            </div>
            <style>@keyframes ocr-spin { to { transform: rotate(360deg); } }</style>
        `;
        document.body.appendChild(ov);
        return ov;
    }

    function updateOcrOverlay(overlay, message) {
        const target = overlay || activeOcrOverlay;
        if (!target) return;
        const msg = target.querySelector('.ocr-message');
        if (msg) msg.textContent = message;
    }

    function loadTesseractScript() {
        if (typeof Tesseract !== 'undefined') return Promise.resolve();
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('Не удалось загрузить Tesseract.js'));
            document.head.appendChild(s);
        });
    }

    async function recognizeScreenshot(file) {
        if (ocrBusy) {
            alert('⏳ Распознавание уже выполняется, подождите...');
            return;
        }

        ocrBusy = true;
        const btn = document.getElementById('ocr-btn');
        if (btn) btn.disabled = true;
        const overlay = showOcrOverlay();
        activeOcrOverlay = overlay;

        try {
            updateOcrOverlay(overlay, 'Загрузка OCR-движка...');
            await loadTesseractScript();

            if (!ocrWorker) {
                console.log('🔧 Инициализация Tesseract (rus)...');
                ocrWorker = await Tesseract.createWorker('rus', 1, {
                    logger: m => {
                        if (!activeOcrOverlay) return;
                        if (m.status === 'recognizing text') {
                            updateOcrOverlay(null, `Распознавание... ${Math.round(m.progress * 100)}%`);
                        } else {
                            updateOcrOverlay(null, m.status);
                        }
                    }
                });
                try { ocrWorker.setParameters({ preserve_interword_spaces: '1' }); } catch (e) {}
            }

            updateOcrOverlay(overlay, 'Подготовка изображения...');

            const img = new Image();
            const objectUrl = URL.createObjectURL(file);
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = objectUrl;
            });

            const canvas = document.createElement('canvas');
            const scale = 2;
            canvas.width = img.width * scale;
            canvas.height = img.height * scale;
            const ctx = canvas.getContext('2d');

            let isDark = false;
            try {
                const probe = document.createElement('canvas');
                probe.width = 64; probe.height = 64;
                const pctx = probe.getContext('2d');
                pctx.drawImage(img, 0, 0, 64, 64);
                const pd = pctx.getImageData(0, 0, 64, 64).data;
                let lum = 0;
                for (let i = 0; i < pd.length; i += 4) lum += pd[i] * 0.299 + pd[i + 1] * 0.587 + pd[i + 2] * 0.114;
                isDark = (lum / (pd.length / 4)) < 128;
            } catch (e) { console.warn('Не удалось определить тему скриншота:', e); }

            ctx.imageSmoothingEnabled = false;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.filter = 'grayscale(1) contrast(1.7)' + (isDark ? ' invert(1)' : '');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            ctx.filter = 'none';

            try {
                const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const d = id.data;
                for (let i = 0; i < d.length; i += 4) {
                    const g = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
                    const v = g > 128 ? 255 : 0;
                    d[i] = d[i + 1] = d[i + 2] = v;
                }
                ctx.putImageData(id, 0, 0);
            } catch (e) { console.warn('Бинаризация не удалась:', e); }

            URL.revokeObjectURL(objectUrl);

            updateOcrOverlay(overlay, 'Распознавание...');
            const { data: { text } } = await ocrWorker.recognize(canvas);
            console.log('📄 Распознанный текст:\n' + text);

            const parsed = parseX5Screenshot(text);
            console.log('🧩 Распознанные данные:', parsed);

            overlay.remove();
            activeOcrOverlay = null;
            showOcrReviewModal(parsed, text);
        } catch (err) {
            overlay.remove();
            activeOcrOverlay = null;
            console.error('❌ OCR ошибка:', err);
            alert('Ошибка распознавания: ' + err.message);
        } finally {
            ocrBusy = false;
            if (btn) btn.disabled = false;
        }
    }

    // ============================================
    // 12c. ВЫБОР ИЗОБРАЖЕНИЯ
    // ============================================
    function dataUrlToFile(dataUrl, filename) {
        const commaIdx = dataUrl.indexOf(',');
        const meta = dataUrl.slice(0, commaIdx);
        const b64 = dataUrl.slice(commaIdx + 1);
        const mimeMatch = meta.match(/:(.*?);/);
        const mime = (mimeMatch && mimeMatch[1]) || 'image/jpeg';
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new File([arr], filename, { type: mime });
    }

    function normalizeToDataUrl(raw) {
        if (!raw) return null;
        return raw.startsWith('data:') ? raw : 'data:image/jpeg;base64,' + raw;
    }

    async function pickViaCapacitor() {
        const Cap = window.Capacitor;
        if (!Cap || !Cap.Plugins || !Cap.Plugins.Camera) return undefined;
        const Camera = Cap.Plugins.Camera;
        const src = (Camera.CameraSource && Camera.CameraSource.Photos) || 'PHOTOS';
        try {
            const photo = await Camera.getPhoto({
                source: src,
                resultType: 'dataUrl',
                allowEditing: false,
                quality: 100
            });
            if (!photo || !photo.dataUrl) return null;
            return dataUrlToFile(photo.dataUrl, 'gallery-screenshot.jpg');
        } catch (e) {
            const msg = String((e && (e.message || e.code)) || e || '').toUpperCase();
            if (msg.includes('CANCEL')) return null;
            console.warn('⚠️ Capacitor Camera недоступен:', e);
            return undefined;
        }
    }

    function pickViaCordova() {
        return new Promise((resolve) => {
            const nav = window.navigator;
            if (!nav || !nav.camera || !window.Camera) { resolve(undefined); return; }
            try {
                nav.camera.getPicture(
                    (raw) => {
                        try { resolve(dataUrlToFile(normalizeToDataUrl(raw), 'gallery-screenshot.jpg')); }
                        catch (e) { console.warn('Cordova: конвертация не удалась', e); resolve(undefined); }
                    },
                    (err) => {
                        const msg = String(err || '').toUpperCase();
                        if (msg.includes('CANCEL')) resolve(null);
                        else { console.warn('⚠️ Cordova Camera недоступен:', err); resolve(undefined); }
                    },
                    {
                        sourceType: window.Camera.PictureSourceType.PHOTOLIBRARY,
                        destinationType: window.Camera.DestinationType.DATA_URL,
                        mediaType: window.Camera.MediaType.ALLPHOTO || window.Camera.MediaType.ALLMEDIA,
                        quality: 100,
                        allowEdit: false,
                        correctOrientation: true,
                        targetWidth: 1600,
                        targetHeight: 1600,
                        encodingType: window.Camera.EncodingType.JPEG
                    }
                );
            } catch (e) { console.warn('⚠️ Cordova Camera ошибка:', e); resolve(undefined); }
        });
    }

    function pickViaFileInput() {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/*';
            input.onchange = (e) => {
                const file = e.target.files[0];
                if (!file) { resolve(null); return; }
                if (file.size > 10 * 1024 * 1024) {
                    alert('❌ Файл слишком большой (макс. 10 МБ)');
                    resolve(null);
                    return;
                }
                resolve(file);
            };
            input.oncancel = () => resolve(null);
            input.click();
        });
    }

    async function openOcrPicker() {
        let file;
        file = await pickViaCapacitor();
        if (file === undefined) file = await pickViaCordova();
        if (file === undefined) file = await pickViaFileInput();
        if (!file) return;
        await recognizeScreenshot(file);
    }

    // ============================================
    // 13. ЭКСПОРТ
    // ============================================
    window.openEntryModal = openEntryModal;
    window.closeEntryModal = closeEntryModal;
    window.submitEntryForm = submitEntryForm;
    window.clearEntryForm = clearEntryForm;
    window.autoCalc = autoCalc;
    window.toggleAutoCalc = toggleAutoCalc;
    window.markManualEdit = markManualEdit;
    window.recalcCurrentByTariff = recalcCurrentByTariff;
    window.cancelEdit = cancelEdit;
    window.clearForm = clearForm;
    window.onDateChange = onDateChange;
    window.updateWeekday = updateWeekday;
    window.updateTariffDisplay = updateTariffDisplay;
    window.switchService = switchService;
    window.DELIVERY_SERVICES = DELIVERY_SERVICES;
    window.currentDeliveryService = currentService;
    window.openOcrPicker = openOcrPicker;

    // ============================================
    // 14. ПАТЧ editRecord
    // ============================================
    let attempts = 0;
    function tryPatch() {
        attempts++;
        if (typeof window.editRecord === 'function' && !window.editRecord.__entryPatchedV510) {
            const w = function (id) { openEntryModal(id); };
            w.__entryPatchedV510 = true;
            window.editRecord = w;
        }
        return attempts >= 30;
    }
    if (!tryPatch()) {
        const t = setInterval(() => { if (tryPatch()) clearInterval(t); }, 200);
    }

    console.log('✅ entry-module v5.10 (ФИКС: «К выплате» 6393,39; поля отвязаны; дата не затирает суммы) загружен');
})();