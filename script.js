"use strict";

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const CACHE_TTL = 30 * 60 * 1000;
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const CURRENT_FIELDS = 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day';
const DAILY_FIELDS = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max';
const $ = id => document.getElementById(id); // Find a page element by its ID.
const form = $('search-form');
const input = $('city-input');
const searchButton = $('search-button');
const citySection = $('city-section');
const cityResults = $('city-results');
const numberFormat = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
let busy = false;
const UNIT_KEY = 'comic-weather:unit';
const RECENT_KEY = 'comic-weather:recent';
let unit = readStorage(UNIT_KEY) === 'F' ? 'F' : 'C';
let displayedWeather = null;

// Original comic-style SVG artwork, shared by every weather panel.
const sun = '<g fill="#ffda45"><path d="M32 3v7m0 44v7M3 32h7m44 0h7M11 11l5 5m32 32 5 5M11 53l5-5m32-32 5-5" fill="none"/><circle cx="32" cy="32" r="17"/><path d="M21 29q2-9 10-10" fill="none" stroke="#fff9e7"/></g>';
const cloud = '<path fill="#fff9e7" d="M13 44a11 11 0 0 1-1-22 16 16 0 0 1 31-3 13 13 0 1 1 7 25Z"/>';
const stormCloud = '<path fill="#a4dbe8" d="M13 39a11 11 0 0 1-1-22 16 16 0 0 1 31-3 13 13 0 1 1 7 25Z"/>';
const rain = '<path d="M19 48l-4 8m19-8-4 8m19-8-4 8" stroke="#2587a8" stroke-width="4" fill="none"/>';
const flake = '<path d="M32 9v46M12 20l40 24M12 44l40-24M24 13l8 7 8-7m-16 38 8-7 8 7M12 29l10-3-1-10m31 19-10 3 1 10M12 35l10 3-1 10m31-19-10-3 1-10" fill="none" stroke="#171923"/>';
const comicIcons = {
  sun,
  moon: '<path fill="#fff9e7" d="M35 7a25 25 0 1 0 22 32A24 24 0 0 1 35 7Z"/><path fill="#ffda45" d="m49 7 3 6 6 2-6 3-3 6-3-6-6-3 6-2Z"/>',
  partly: '<g transform="translate(-5 -6) scale(.8)">'+sun+'</g>'+cloud,
  cloud,
  fog: '<path fill="#a4dbe8" d="M13 33a11 11 0 0 1-1-22 16 16 0 0 1 31-3 13 13 0 1 1 7 25Z"/><path d="M8 42h42M17 51h39M8 59h30" fill="none"/>',
  drizzle: cloud+'<path d="M22 51l-2 4m15-4-2 4m15-4-2 4" stroke="#2587a8" fill="none"/>',
  rain: stormCloud+rain,
  snow: '<circle cx="32" cy="32" r="27" fill="#a4dbe8"/>'+flake,
  showers: stormCloud+rain+'<path d="M11 49l-4 8m45-4-3 7m-12-1-2 3" stroke="#2587a8" stroke-width="3" fill="none"/>',
  snowShowers: stormCloud+'<g transform="translate(9 39) scale(.34)">'+flake+'</g><g transform="translate(34 39) scale(.34)">'+flake+'</g>',
  thunder: stormCloud+'<path fill="#ffda45" d="m33 29-13 18h13l-6 14 23-22H36l7-10Z"/>',
  unknown: '<circle cx="32" cy="32" r="26" fill="#fff9e7"/><path d="M22 23a10 10 0 1 1 14 9q-4 2-4 8" fill="none" stroke-width="5"/><circle cx="32" cy="49" r="2" fill="#171923"/>'
};

// Render only trusted, locally defined SVG markup; API values never enter markup.
function renderIcon(container, key) {
  const artwork = Object.hasOwn(comicIcons, key) ? comicIcons[key] : comicIcons.unknown;
  container.innerHTML = '<svg class="comic-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false" stroke="#171923" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">'+artwork+'</svg>';
}

// The same WMO code mapping is used by current and daily weather cards.
const weatherGroups = [
  { codes: [0], label: 'صاف', icon: 'sun' },
  { codes: [1, 2], label: 'کمی ابری', icon: 'partly' },
  { codes: [3], label: 'ابری', icon: 'cloud' },
  { codes: [45, 48], label: 'مه', icon: 'fog' },
  { codes: [51, 53, 55, 56, 57], label: 'نم‌نم باران', icon: 'drizzle' },
  { codes: [61, 63, 65, 66, 67], label: 'باران', icon: 'rain' },
  { codes: [71, 73, 75, 77], label: 'برف', icon: 'snow' },
  { codes: [80, 81, 82], label: 'رگبار باران', icon: 'showers' },
  { codes: [85, 86], label: 'رگبار برف', icon: 'snowShowers' },
  { codes: [95, 96, 99], label: 'رعد و برق', icon: 'thunder' }
];

// Return a shared description and icon, with a moon for clear nights.
function weatherInfo(code, isDay = 1) {
  const match = weatherGroups.find(group => group.codes.includes(code));
  if (!match) return { label: 'نامشخص', icon: 'unknown' };
  return { label: match.label, icon: code === 0 && isDay === 0 ? 'moon' : match.icon };
}

// Build query URLs without manually concatenating user input.
function apiUrl(base, parameters) {
  const url = new URL(base);
  url.search = new URLSearchParams(parameters).toString();
  return url;
}

// Check HTTP status before decoding the JSON response.
async function fetchJSON(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json();
}

// Display all feedback inside the page instead of using alert dialogs.
function showMessage(text = '', error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}

// Prevent duplicate requests from the form and city-selection controls.
function setBusy(value) {
  busy = value;
  searchButton.disabled = value;
  form.setAttribute('aria-busy', String(value));
  $('search-button-label').textContent = value ? 'در حال دریافت…' : 'جستجو';
  document.querySelectorAll('#city-results button, #recent-cities button').forEach(button => {
    button.disabled = value;
  });
}

// A place must have a name and usable coordinates before it can be selected.
function validCity(city) {
  return city && typeof city.name === 'string' && city.name.trim() !== '' &&
    Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
    Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

// Keep display spellings free of hamza without changing stored city data.
function displayName(value) {
  return String(value).replace(/\u0624/g, 'و').replace(/\u06c0/g, 'ه').replace(/ه\u0654/g, 'ه').replace(/\u0654/g, '');
}

// Include the province and country to distinguish cities with the same name.
function cityLabel(city) {
  return [city.name, city.admin1 || 'استان نامشخص', city.country || 'کشور نامشخص'].map(displayName).join('، ');
}

// Create a DOM element with textContent so API data is never interpreted as HTML.
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Format measurements in Persian and keep missing values distinct from zero.
function measurement(value, unit) {
  return Number.isFinite(value) ? `${numberFormat.format(value)} ${unit}` : 'نامشخص';
}

// Convert locally from the API's Celsius values without making another request.
function temperature(value) {
  const converted = unit === 'F' && Number.isFinite(value) ? value * 9 / 5 + 32 : value;
  return measurement(converted, unit === 'F' ? '°F' : '°C');
}

// Update the control to reflect the persisted temperature preference.
function updateUnitButton() {
  const button = $('unit-button');
  button.textContent = unit === 'F' ? 'تغییر به سلسیوس' : 'تغییر به فارنهایت';
  button.setAttribute('aria-pressed', String(unit === 'F'));
}

// Change every displayed temperature without touching cache age or the network.
function toggleUnit() {
  unit = unit === 'C' ? 'F' : 'C';
  writeStorage(UNIT_KEY, unit);
  updateUnitButton();
  if (displayedWeather) renderWeather(displayedWeather.city, displayedWeather.data);
}

// Format the city-local forecast date independently of the browser time zone.
function dayName(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('fa-IR', { weekday: 'long', timeZone: 'UTC' });
}

// Verify the daily arrays contain seven aligned entries and current data exists.
function validForecast(data) {
  return Boolean(data && data.current && typeof data.current === 'object' && data.daily &&
    ['time', ...DAILY_FIELDS.split(',')].every(key => Array.isArray(data.daily[key]) && data.daily[key].length >= 7) &&
    data.daily.time.slice(0, 7).every(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))));
}

// Create one daily panel from the matching indexes in the response arrays.
function forecastCard(daily, i) {
  const info = weatherInfo(daily.weather_code[i]);
  const card = element('article', 'forecast-card');
  const icon = element('span', 'forecast-icon');
  renderIcon(icon, info.icon);
  icon.setAttribute('aria-hidden', 'true');
  const temperatures = element('div', 'forecast-temperatures');
  const high = element('p', '', 'بیشینه');
  const low = element('p', '', 'کمینه');
  high.append(element('strong', '', temperature(daily.temperature_2m_max[i])));
  low.append(element('strong', '', temperature(daily.temperature_2m_min[i])));
  temperatures.append(high, low);
  card.append(element('h3', '', i === 0 ? 'امروز' : dayName(daily.time[i])), icon,
    element('p', 'forecast-condition', info.label), temperatures,
    element('p', 'forecast-rain', `بارش: ${measurement(daily.precipitation_probability_max[i], '٪')}`));
  return card;
}

// Render all weather values and toggle the CSS class for day or night.
function renderWeather(city, data) {
  displayedWeather = { city, data };
  const current = data.current;
  const info = weatherInfo(current.weather_code, current.is_day);
  $('current-location').textContent = [city.name, city.country || 'کشور نامشخص'].map(displayName).join('، ');
  $('current-temp').textContent = temperature(current.temperature_2m);
  $('feels-like').textContent = temperature(current.apparent_temperature);
  $('humidity').textContent = measurement(current.relative_humidity_2m, '٪');
  $('wind').textContent = measurement(current.wind_speed_10m, 'کیلومتر بر ساعت');
  $('current-description').textContent = info.label;
  renderIcon($('current-icon'), info.icon);
  $('current-period').textContent = current.is_day === 0 ? 'اونجا شبه' : 'اونجا روزه';
  $('current-card').classList.toggle('night', current.is_day === 0);
  $('forecast-grid').replaceChildren();
  for (let i = 0; i < 7; i++) $('forecast-grid').append(forecastCard(data.daily, i));
  $('empty-state').hidden = true;
  $('current-section').hidden = false;
  $('forecast-section').hidden = false;
}

// Retrieve Celsius weather data for the exact coordinates and city-local time.
async function requestForecast(city) {
  const data = await fetchJSON(apiUrl(FORECAST_URL, {
    latitude: city.latitude, longitude: city.longitude, current: CURRENT_FIELDS,
    daily: DAILY_FIELDS, timezone: 'auto', forecast_days: 7
  }));
  if (!validForecast(data)) throw new Error('Invalid forecast');
  return data;
}

// Key the weather cache by coordinates rather than the spelling of the city.
function cacheKey(city) {
  return `comic-weather:forecast:${city.latitude},${city.longitude}`;
}

// Storage may be disabled or contain invalid JSON; the network still works.
function readStorage(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch (error) {
    return fallback;
  }
}

// Ignore storage failures (for example quota limits) without breaking the UI.
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Weather remains usable even when browser storage is unavailable.
  }
}

// Read and validate a previously saved forecast and its receipt timestamp.
function readCache(city) {
  const entry = readStorage(cacheKey(city));
  if (!entry || !Number.isFinite(entry.receivedAt) || entry.receivedAt > Date.now() ||
    !validForecast(entry.data)) return null;
  return entry;
}

// Identify whether weather was just fetched or came from local storage.
function showSource(type, receivedAt) {
  const age = Math.max(0, Math.floor((Date.now() - receivedAt) / 60000));
  const source = $('data-source');
  source.classList.toggle('stale', type === 'stale');
  if (type === 'stale') source.textContent = `داده قدیمی (${numberFormat.format(age)} دقیقه پیش دریافت شده)`;
  else if (type === 'cache') source.textContent = `از حافظه موقت (${numberFormat.format(age)} دقیقه پیش دریافت شده)`;
  else source.textContent = 'داده تازه از سرویس هواشناسی';
}

// Read up to five valid and distinct recently viewed cities.
function readRecentCities() {
  const stored = readStorage(RECENT_KEY, []);
  if (!Array.isArray(stored)) return [];
  const seen = new Set();
  return stored.filter(city => {
    if (!validCity(city) || seen.has(cacheKey(city))) return false;
    seen.add(cacheKey(city));
    return true;
  }).slice(0, 5);
}

let recentCities = readRecentCities();

// Recent-city buttons load forecasts directly, with no geocoding request.
function renderRecentCities() {
  const container = $('recent-cities');
  container.replaceChildren();
  for (const city of recentCities) {
    const button = element('button', '', displayName(city.name));
    button.title = cityLabel(city);
    button.setAttribute('aria-label', cityLabel(city));
    button.type = 'button';
    button.disabled = busy;
    // Reuse the saved coordinates when a history item is selected.
    button.addEventListener('click', () => loadWeather(city));
    container.append(button);
  }
  $('recent-section').hidden = recentCities.length === 0;
}

// Move the displayed city to the front, deduplicate by coordinates and save.
function rememberCity(city) {
  recentCities = [city, ...recentCities.filter(item => cacheKey(item) !== cacheKey(city))].slice(0, 5);
  writeStorage(RECENT_KEY, recentCities);
  renderRecentCities();
}

// Reuse a forecast younger than 30 minutes; replace older data after fetching.
async function loadWeather(city) {
  if (busy) return;
  setBusy(true);
  showMessage('در حال دریافت وضعیت هوا…');
  const cached = readCache(city);
  try {
    if (cached && Date.now() - cached.receivedAt < CACHE_TTL) {
      renderWeather(city, cached.data);
      showSource('cache', cached.receivedAt);
    } else {
      const data = await requestForecast(city);
      const receivedAt = Date.now();
      writeStorage(cacheKey(city), { data, receivedAt });
      renderWeather(city, data);
      showSource('live', receivedAt);
    }
    rememberCity(city);
    citySection.hidden = true;
    showMessage();
  } catch (error) {
    if (cached) {
      renderWeather(city, cached.data);
      showSource('stale', cached.receivedAt);
      rememberCity(city);
      citySection.hidden = true;
      showMessage('ارتباط با سرویس برقرار نشد؛ داده قدیمی این شهر نمایش داده می‌شود.', true);
    } else {
      showMessage('دریافت وضعیت هوا ممکن نشد. دوباره تلاش کنید.', true);
    }
  } finally {
    setBusy(false);
  }
}

// Create selectable search results; the user decides when names are ambiguous.
function renderCities(cities) {
  cityResults.replaceChildren();
  for (const city of cities) {
    const button = element('button', '', cityLabel(city));
    button.type = 'button';
    // Load the weather for the chosen result, not a second geocoding query.
    button.addEventListener('click', () => loadWeather(city));
    cityResults.append(button);
  }
  citySection.hidden = false;
}

// Highlight the placeholder and replay the shake on every empty submission.
function showEmptyInputError() {
  input.value = '';
  input.setAttribute('aria-invalid', 'true');
  input.focus();
  input.classList.remove('invalid-shake');
  void input.offsetWidth;
  input.classList.add('invalid-shake');
  showMessage('لطفاً نام شهر را وارد کنید.', true);
}

// Clear the empty-input error as soon as the user enters a city.
function clearEmptyInputError() {
  if (!input.hasAttribute('aria-invalid') || !input.value.trim()) return;
  input.removeAttribute('aria-invalid');
  input.classList.remove('invalid-shake');
  if ($('message').textContent === 'لطفاً نام شهر را وارد کنید.') showMessage();
}

// Handle button and Enter submissions with no page reload or empty API request.
async function searchCity(event) {
  event.preventDefault();
  if (busy) return;
  const name = input.value.trim();
  citySection.hidden = true;
  if (!name) {
    showEmptyInputError();
    return;
  }
  clearEmptyInputError();
  setBusy(true);
  showMessage('در حال جستجوی شهر…');
  let cities;
  try {
    const data = await fetchJSON(apiUrl(GEOCODING_URL, { name, count: 5, language: 'fa' }));
    cities = Array.isArray(data.results) ? data.results.filter(validCity) : [];
    if (!cities.length) showMessage('شهری با این نام پیدا نشد', true);
    else if (cities.length > 1) {
      renderCities(cities);
      showMessage();
    }
  } catch (error) {
    showMessage('جستجوی شهر ممکن نشد. اتصال اینترنت را بررسی کنید.', true);
  } finally {
    setBusy(false);
  }
  if (cities && cities.length === 1) await loadWeather(cities[0]);
}

form.addEventListener('submit', searchCity);
input.addEventListener('input', clearEmptyInputError);

$('unit-button').addEventListener('click', toggleUnit);
updateUnitButton();

renderRecentCities();
renderIcon($('empty-icon'), 'sun');
