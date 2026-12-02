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

// The same WMO code mapping is used by current and daily weather cards.
const weatherGroups = [
  { codes: [0], label: 'صاف', icon: '☀️' },
  { codes: [1, 2], label: 'کمی ابری', icon: '⛅' },
  { codes: [3], label: 'ابری', icon: '☁️' },
  { codes: [45, 48], label: 'مه', icon: '🌫️' },
  { codes: [51, 53, 55, 56, 57], label: 'نم‌نم باران', icon: '🌦️' },
  { codes: [61, 63, 65, 66, 67], label: 'باران', icon: '🌧️' },
  { codes: [71, 73, 75, 77], label: 'برف', icon: '❄️' },
  { codes: [80, 81, 82], label: 'رگبار باران', icon: '🌧️' },
  { codes: [85, 86], label: 'رگبار برف', icon: '🌨️' },
  { codes: [95, 96, 99], label: 'رعد و برق', icon: '⛈️' }
];

// Return a shared description and symbol, with a moon for clear nights.
function weatherInfo(code, isDay = 1) {
  const match = weatherGroups.find(group => group.codes.includes(code));
  if (!match) return { label: 'نامشخص', icon: '؟' };
  return { label: match.label, icon: code === 0 && isDay === 0 ? '🌙' : match.icon };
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
  searchButton.textContent = value ? 'در حال دریافت…' : 'جستجو ←';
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

// Include the province and country to distinguish cities with the same name.
function cityLabel(city) {
  return [city.name, city.admin1 || 'استان نامشخص', city.country || 'کشور نامشخص'].join('، ');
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
  const icon = element('span', 'forecast-icon', info.icon);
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
  $('current-location').textContent = [city.name, city.country || 'کشور نامشخص'].join('، ');
  $('current-temp').textContent = temperature(current.temperature_2m);
  $('feels-like').textContent = temperature(current.apparent_temperature);
  $('humidity').textContent = measurement(current.relative_humidity_2m, '٪');
  $('wind').textContent = measurement(current.wind_speed_10m, 'کیلومتر بر ساعت');
  $('current-description').textContent = info.label;
  $('current-icon').textContent = info.icon;
  $('current-period').textContent = current.is_day === 0 ? 'نمای شب' : 'نمای روز';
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
  if (type === 'stale') source.textContent = `دادهٔ قدیمی · ${numberFormat.format(age)} دقیقه پیش دریافت شده`;
  else if (type === 'cache') source.textContent = `از حافظهٔ موقت · ${numberFormat.format(age)} دقیقه پیش دریافت شده`;
  else source.textContent = 'دادهٔ تازه از سرویس هواشناسی';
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
    const button = element('button', '', city.name);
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
      showMessage('ارتباط با سرویس برقرار نشد؛ دادهٔ قدیمی این شهر نمایش داده می‌شود.', true);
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

// Handle button and Enter submissions with no page reload or empty API request.
async function searchCity(event) {
  event.preventDefault();
  if (busy) return;
  const name = input.value.trim();
  citySection.hidden = true;
  if (!name) {
    showMessage('لطفاً نام شهر را وارد کنید.', true);
    input.focus();
    return;
  }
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

$('unit-button').addEventListener('click', toggleUnit);
updateUnitButton();

renderRecentCities();
