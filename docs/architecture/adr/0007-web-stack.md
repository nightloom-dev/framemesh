# ADR-0007: Стек web — React + Vite без лишних библиотек

- Статус: accepted
- Дата: 2026-12-13
- Машина/автор: naezo (модуль web)
- Задача: M1, PHASE0 N4

## Контекст

SPEC §3.1: React + Vite + TS, WebCrypto, Canvas. Две страницы (`/`, `/guide`), состояние — поток событий
джоба (SPEC §6.2) и Replay (§9.4); правило «простой код без лишних зависимостей» (§1.2).

## Варианты

1. React + Vite + роутер + стейт-менеджер + UI-кит.
2. React + Vite, остальное — платформа: `location.pathname`, `useReducer`, CSS-переменные, `<video>`, Canvas.

## Решение

Вариант 2.
- Зависимости `apps/web`: `react`, `react-dom`; dev — `vite`, `@types/react`, `@types/react-dom`.
  `@vitejs/plugin-react` не нужен: Vite 8 сам компилирует TSX (`jsx: react-jsx` в tsconfig), Fast Refresh
  не критичен.
- Маршруты — по `location.pathname` (`/`, `/guide`); состояние джоба — чистый редьюсер над `JobEvent`
  (тестируется vitest без DOM); стили — переменные тёмной темы в `styles.css`, CSS области — файлом рядом с её
  компонентом; моноширинный шрифт системный.
- Источник событий один интерфейс: live (`/ws/jobs/:id` + `/api`) и Replay (`/replay/<run>/…` статикой,
  формат `ReplayManifest`). Проверка кадра — `verifyFrame` из `@framemesh/protocol` в браузере.
- Dev: `vite` проксирует `/api` и `/ws` на `COORDINATOR_URL` (по умолчанию `http://localhost:8080`).
- AC-3: e2e собирает `@framemesh/protocol` через `vite build` (lib, в память) и грузит в страницу —
  тестовый код не попадает в продукт.

## Последствия

- `deps.allow`: react, react-dom, vite, @types/react, @types/react-dom → ADR-0007.
- `apps/web/tsconfig.json` переопределяет `module/moduleResolution: Bundler`, `jsx: react-jsx`.
- Новые UI-библиотеки — только новым ADR.
