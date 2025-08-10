// ------------------------------------------------------
// İskenderun Belediyesi | Arıza Takip Sistemi - script.js
// (küme balonu yok + All-Pin → mahalle checkbox mantığı)
// + Rota Oluşturma ve Pin Ekleme
// ------------------------------------------------------

/* =============== 0. TÜRKÇE NORMALİZASYON =============== */
/* ğ→g, ş→s, ç→c, ö→o, ü→u, ı→i  (ve hepsi küçük) */
function normalize(str) {
  return str
    .toLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ş/g, 's')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ı/g, 'i');
}

/* Arama dizgesini boşluklara göre ayırıp normalize eder */
function getSearchTokens(raw) {
  return normalize(raw)
           .split(/\s+/)          // birden çok boşluk da ayrılır
           .filter(t => t);       // boş stringleri at
}

/* Bir kayıt (item) bu token’ların hepsini karşılıyor mu? */
function matchItemByTokens(item, tokens) {
  if (tokens.length === 0) return true;   // boş filtre ⇒ hepsi eşleşir

  const mahalleNorm = normalize(item.Mahalle);
  const idStr       = item.ArizaID.toString();

  return tokens.every(tok => {
    if (/^\d+$/.test(tok)) {              // sadece rakamsa → ID koşulu
      return idStr.includes(tok);
    }
    return mahalleNorm.includes(tok);     // aksi hâlde mahalle koşulu
  });
}

/* =============== 1. SABİTLER & HARİTA =============== */
const HATAY_CENTER      = [36.4, 36.2];
const DEFAULT_ZOOM      = 12;
const SINGLE_FAULT_ZOOM = 17;
const DEBUG             = false;

// tarayıcı mobil mi?
const IS_MOBILE = window.innerWidth <= 768          // genişlik eşiği
               || (navigator.userAgentData?.mobile ?? false) // yeni API
               || L.Browser?.mobile;               // Leaflet’in kendi bayrağı

let useMarkerSystem = true; // false = Leaflet.glify, true = Leaflet Marker

const map = L.map('map', { preferCanvas: true }).setView(HATAY_CENTER, DEFAULT_ZOOM);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© OpenStreetMap contributors'
}).addTo(map);

L.glify.longitudeFirst();  

/* =============== 2. KATMAN & ÖN-BELLEK =============== */
const routeLayer   = L.featureGroup().addTo(map);
let glifyLayer;
let P_MARKERS = [];
const allPinsLayer = L.featureGroup().addTo(map);
const routeCache = {};
let currentUser = null;
let userRoutesCache = null;       // [{ id, user_id, … }, …]
let routeItemsCache = new Set();  // Kullanıcının görebildiği tüm arıza_id’ler
let DATA      = [];               // csv’den gelen kayıtlar
const selectedMahalles = new Set(); // All-Pin açıkken seçili mahalleler
let mobileTempMarker = null;   // Mobile pin temp
/* =============== ROTA DEĞİŞKENİ =============== */
let currentRouteId     = null;     // Oluşturulan rota ID’si
let routeSelectionMode = false;    // Seçim modu aktif mi?
let selectedArizaIds   = [];       // Seçilen arıza ID’leri

/* ------------- Yardımcı: Popup ------------- */
function buildPopup(item) {
  // Google Maps URL’si varsa kullan, yoksa koordinattan üret
  const gmaps = item.GoogleMapsAdres;

  return `
    <div style="text-align:center;min-width:140px;font-family:system-ui,sans-serif;">
      <strong style="font-size:14px;line-height:1.35;">
        #${item.ID}<br>
        ${item.Mahalle} / ${item.ArizaID}
      </strong><br>

      <a href="${gmaps}" target="_blank"
         style="
           display:inline-block;
           margin:8px 0 6px;
           padding:6px 12px;
           font-size:13px;
           border-radius:6px;
           background:#1a73e8;
           color:#fff;
           text-decoration:none;
           transition:opacity .2s;">
           Google Haritalar'da aç
           <i class="fas fa-arrow-up-right-from-square" style="margin-left:6px;margin-right:6px;"></i>
      </a><br>

      <button class="detailBtn"
              style="
                margin-top:4px;
                padding:6px 12px;
                font-size:13px;
                border:none;
                border-radius:6px;
                background:#434343;
                color:#fff;
                cursor:pointer;">
        Detayları Gör
      </button>
    </div>
  `;
}

/* -------- Marker Üret (pin-ikonlu, ucu tam oturan) -------- */
const redPinIcon = L.icon({
  iconUrl: '/img/red-pin.png',
  iconSize:   [24, 24],
  iconAnchor: [12, 12],
  popupAnchor:[0, -24]
});

const orangePinIcon = L.icon({
  iconUrl:   '/img/orange-pin.png',
  iconSize:  [24, 24],
  iconAnchor:[12, 12],
  popupAnchor:[0, -24]
});

const greenPinIcon = L.icon({
  iconUrl: '/img/green-pin.png',
  iconSize:[24,24],
  iconAnchor:[12,12],
  popupAnchor:[0,-24]
});

function createMarkersForItem(item) {
  let icon;
  if (item.FixedPhotoPath) {
    icon = greenPinIcon;
  } else if (routeItemsCache.has(item.ID)) {
    icon = orangePinIcon;
  } else {
    icon = redPinIcon;
  }
  const m = L.marker([+item.Lat, +item.Lng], { icon });

  if (routeSelectionMode && selectedArizaIds.includes(item.ID)) {
    m.setOpacity(0.5);
  }
  else
  {
    m.setOpacity(1);
  }

  // Popup yalnızca rota seçim modu kapalıyken bağlanacak
  if (!routeSelectionMode) {
    m.bindPopup(buildPopup(item));
  }

  // Tıklama olayı: Rota seçim modunda popup açılmasını engelle
  m.on('click', e => {
    if (routeSelectionMode) {
      const idx = selectedArizaIds.indexOf(item.ID);
      if (idx === -1) {
        selectedArizaIds.push(item.ID);
        e.target.setOpacity(0.5);
      } else {
        selectedArizaIds.splice(idx, 1);
        e.target.setOpacity(1);
      }
      // Popup açılmasını durdur
      e.originalEvent.preventDefault();
      e.originalEvent.stopPropagation();
    }
  });

  // Popup açıldığında detay butonunu bağla (yalnızca rota modu kapalıyken)
  if (!routeSelectionMode) {
    m.on('popupopen', e => {
      const popupNode = e.popup._contentNode;
      const detayBtn = popupNode.querySelector('.detailBtn');
      if (detayBtn) detayBtn.onclick = () => openModal(item);
    });
  }

  return { marker: m, item };
}


/* =============== 3. KULLANICI & ROTA BUTONU =============== */
window.addEventListener('DOMContentLoaded', () => {
  fetch('/api/me', { credentials: 'include' })
    .then(r => r.json())
    .then(d => {
      if (!d.ok) return window.location = '/login.html';
      currentUser = d.user;
      buildUserMenu(d.user);
      initRouteButton(d.user);
      initRouteSelect(d.user);
    })
    .catch(() => window.location = '/login.html');
});

document.querySelectorAll('.pin-filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    btn.classList.toggle('active');
    btn.setAttribute('aria-pressed', btn.classList.contains('active'));

    const icon = btn.querySelector('.status-icon');
    icon.classList.toggle('fa-times', !btn.classList.contains('active'));
    icon.classList.toggle('fa-check', btn.classList.contains('active'));

    repaintMarkers();
  });
});

function initRouteSelect(user) {
  const sel = document.getElementById('routeSelect');
  fetch('/api/routes', { credentials: 'include' })
    .then(r => r.json())
    .then(d => {
      if (!d.ok) return;
      sel.innerHTML = '<option value="">➤ Bir rota seçin…</option>';
      d.routes.forEach(rt => {
        const o = document.createElement('option');
        o.value = rt.id;
        o.textContent = `#${rt.id} ${rt.name} (${rt.start_date}→${rt.end_date})`;
        sel.appendChild(o);
      });
      sel.style.display = 'inline-block';
    });
  sel.addEventListener('change', async e => {
    const id = e.target.value;
    if (!id) {
      currentRouteId = null;
      routeLayer.clearLayers();
      selectedMahalles.clear();
      document.querySelectorAll('.accordion-header').forEach(header => {
        const content = header.nextElementSibling;
        const icon = header.querySelector('i');
        content.style.display = 'none';
        icon.classList.remove('fa-chevron-down');
        icon.classList.add('fa-chevron-right');
        content.querySelectorAll('.subgroup-header').forEach(sgHeader => {
          const ul = sgHeader.nextElementSibling;
          const ic = sgHeader.querySelector('i');
          ul.style.display = 'none';
          ic.classList.remove('fa-chevron-down');
          ic.classList.add('fa-chevron-right');
        });
      });
      updateMahalleCheckboxes();
      refreshPins();
      return;
    }
    currentRouteId = id;
    showSpinner();
    await showRouteOnMap(id);
    if (window.repaintMarkers) repaintMarkers()
    hideSpinner();

    const bounds = routeLayer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] });
  });
}

async function showRouteOnMap(routeId) {
  if (routeCache[routeId]) {
    const { geometry, markerIDs } = routeCache[routeId];
    routeLayer.clearLayers();
    L.geoJSON(geometry, {
      style: { weight: 4, color: '#3388ff', opacity: 0.8 }
    }).addTo(routeLayer);
    // Önbellekte varsa pinleri yeniden çizme, sadece rotayı güncelle
    return;
  }

  routeLayer.clearLayers();
  const res = await fetch(`/api/routes/${routeId}`, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();

  const items = Array.isArray(json.items) ? json.items
             : Array.isArray(json) ? json
             : Array.isArray(json.rows) ? json.rows
             : [];
  if (items.length < 2) {
    alert('En az iki nokta olmalı.');
    return;
  }

  const latlngs   = [];
  const coordStrs = [];
  const markerIDs = [];

  items.forEach(it => {
    const lat = parseFloat(it.Lat), lng = parseFloat(it.Lng);
    if (isNaN(lat) || isNaN(lng)) return;

    latlngs.push([lat, lng]);
    coordStrs.push(`${lng},${lat}`);

    const id = it.ariza_id ?? it.ariza_pk ?? it.ArizaID ?? it.ID;
    markerIDs.push(id);
  });

  const coordsParam = coordStrs.join(';');
  const tripUrl = `https://router.project-osrm.org/trip/v1/driving/${coordsParam}` +
                  `?overview=full&geometries=geojson&source=first&destination=last&roundtrip=false`;
  const tripRes  = await fetch(tripUrl);
  const tripData = await tripRes.json();

  let geometry;
  if (tripData.code === 'Ok' && tripData.trips?.length) {
    geometry = tripData.trips[0].geometry;
  } else {
    geometry = { type: 'LineString', coordinates: latlngs.map(a => [a[1], a[0]]) };
  }

  L.geoJSON(geometry, {
    style: { weight: 4, color: '#3388ff', opacity: 0.8 }
  }).addTo(routeLayer);

  routeCache[routeId] = { geometry, markerIDs };

  // Pinleri güncelle, ama seçili pinlerin şeffaflığını koru
  if (window.repaintMarkers) repaintMarkers(true);

  const bounds = routeLayer.getBounds();
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40] });
}

function showSpinner() {
  document.getElementById('spinner').classList.add('show');
}
function hideSpinner() {
  document.getElementById('spinner').classList.remove('show');
}

function initRouteButton(user) {
  if (user.role === 'admin') {
    const btn = document.getElementById('routeCreateBtn');
    btn.style.display = 'inline-block';
    btn.addEventListener('click', openRouteModal);
  }
}

/* =============== 4. KULLANICI MENÜSÜ =============== */
function buildUserMenu(user) {
  window.currentUser  = user;
  const dropdown = document.getElementById('userDropdown');
  const userIcon = document.getElementById('userIcon');

  let html = `<div class="dropdown-header">Merhaba, ${user.name}</div>`;
  html += `<a href="#" id="profileLink">Profilim</a>`;
  if (user.role === 'admin') {
    html += `<a href="#" id="manageUsersLink">Kullanıcı Yönetimi</a>`;
    html += `<a href="#" id="manageRoutesLink">Rota Yönetimi</a>`;
  }
  html += `<a href="#" id="logoutLink">Çıkış Yap</a>`;
  dropdown.innerHTML = html;

  dropdown.style.display = 'none';
  dropdown.setAttribute('aria-hidden', 'true');

  userIcon.addEventListener('click', e => {
    e.stopPropagation();
    const isHidden = dropdown.getAttribute('aria-hidden') === 'true';
    dropdown.style.display = isHidden ? 'block' : 'none';
    dropdown.setAttribute('aria-hidden', isHidden ? 'false' : 'true');
  });

  document.addEventListener('click', e => {
    if (!dropdown.contains(e.target) && e.target !== userIcon) {
      dropdown.style.display = 'none';
      dropdown.setAttribute('aria-hidden', 'true');
    }
  });

  document.getElementById('profileLink').addEventListener('click', e => {
    e.preventDefault();
    document.getElementById('profileUsernameDisplay').innerText = user.name;
    document.getElementById('profilePassword').value = '';
    document.getElementById('profilePasswordConfirm').value = '';
    document.getElementById('profileModal').style.display = 'flex';
    openDialog(profileModal);
  });

  if (user.role === 'admin') {
    document.getElementById('manageUsersLink').addEventListener('click', e => {
      e.preventDefault();
      openUserMgmt();
    });
    document.getElementById('manageRoutesLink').addEventListener('click', e => {
      e.preventDefault();
      openRouteMgmt();
    });
  }

  document.getElementById('logoutLink').addEventListener('click', async e => {
    e.preventDefault();
    await fetch('/api/logout', { method: 'POST', credentials: 'include' });
    window.location = '/login.html';
  });
}

/* =============== 5. ROTA MODAL İŞLEMLERİ =============== */
function openRouteModal() {
  const modal = document.getElementById('routeModal');
  openDialog(modal);
  loadUsersIntoSelect();
  routeForm.style.display = 'block';
  finishRouteBtn.style.display = 'none';
}

document.getElementById('closeRouteModal').addEventListener('click', () => {
  closeDialog(document.getElementById('routeModal'), document.getElementById('userIcon'));
});

async function loadUsersIntoSelect() {
  const sel = document.getElementById('routeUser');
  fetch('/api/users', { credentials: 'include' })
    .then(r => r.json())
    .then(d => {
      if (!d.ok) return alert('Kullanıcı listesi alınamadı');
      sel.innerHTML = '<option value="">Seçiniz…</option>';
      d.users.forEach(u => {
        const o = document.createElement('option');
        o.value = u.id;
        o.textContent = `${u.name} (${u.username})`;
        sel.appendChild(o);
      });
    });
}

document.getElementById('routeForm').addEventListener('submit', e => {
  e.preventDefault();
  window._routeMeta = {
    user_id: +document.getElementById('routeUser').value,
    name: document.getElementById('routeName').value,
    start_date: document.getElementById('routeStart').value,
    end_date: document.getElementById('routeEnd').value
  };
  routeSelectionMode = true;
  selectedArizaIds = [];
  document.getElementById('routeInfo').textContent =
    'Arıza pinlerine tıklayarak seçin, bitince "Seçimi Bitir"e tıklayın.';
  document.getElementById('routeModal').style.display = 'none';
  setPageInert(false); // Sayfayı etkileşimli hale getir
  document.getElementById('finishRouteBtn').style.display = 'inline-block';
  refreshPins();
});

/* =============== 6. VERİ YÜKLEME & PIN YENİLEME =============== */
async function loadUserRoutesAndItems() {
  const rr = await fetch('/api/routes', { credentials: 'include' }).then(r => r.json());
  if (!rr.ok) throw new Error('Rota yüklenemedi');
  const visible = rr.routes.filter(rt =>
    currentUser.role === 'admin' || rt.user_id === currentUser.id
  );
  console.log('🔄 Görülebilen rota ID’leri:', visible.map(rt => rt.id));
  userRoutesCache = visible;

  const itemsLists = await Promise.all(
    visible.map(rt =>
      fetch(`/api/routes/${rt.id}/items`, { credentials: 'include' })
        .then(r => r.json())
        .then(d => d.ok ? d.items : [])
    )
  );
  routeItemsCache = new Set(
    itemsLists.flat().map(it => it.ariza_id)
  );
  console.log('🔶 routeItemsCache (arıza_id set):', Array.from(routeItemsCache));
}

/* =============== 6. VERİ YÜKLEME & PIN YENİLEME =============== */
async function refreshPins() {
  try {
    
    await loadUserRoutesAndItems();
    const rows = await fetch('/api/records', { credentials: 'include' })
      .then(r => r.json());
    if (!Array.isArray(rows)) {
      console.error('API yanıtı dizi değil:', rows);
      return window.location = '/login.html';
    }
    
    const showGreen  = document.querySelector('.pin-filter-btn[data-color="green"]').classList.contains('active');
    const showOrange = document.querySelector('.pin-filter-btn[data-color="orange"]').classList.contains('active');
    const showRed    = document.querySelector('.pin-filter-btn[data-color="red"]').classList.contains('active');

    const newData = rows.filter(r => r.Mahalle && r.ID && r.Lat && r.Lng && r.ArizaID);
    const currentCenter = map.getCenter();
    const currentZoom   = map.getZoom();

    const searchBox    = document.getElementById('searchBox');
    const pinAllCheckbox = document.getElementById('pinAll');
    const showAll      = pinAllCheckbox.checked;
    const tokens       = getSearchTokens(searchBox.value);
    const hasQuery     = tokens.length > 0;
    const showRoute    = !!currentRouteId;

    if (showRoute && !routeCache[currentRouteId]) {
      console.log('⚠️ Rota cache eksik, showRouteOnMap çağrılıyor →', currentRouteId);
      await showRouteOnMap(currentRouteId);
    }

    // -------- Marker sistemi --------
    if (useMarkerSystem) {
      allPinsLayer.clearLayers();
      if (glifyLayer) {
        glifyLayer.remove();
        glifyLayer = null;
      }
      P_MARKERS = newData.map(item => createMarkersForItem(item));
      const filteredMarkers = P_MARKERS.filter(({ item }) => {
        const isFixed        = !!item.FixedPhotoPath;
        const inAnyRoute     = routeItemsCache.has(item.ID);
        const matchesFilter  = matchItemByTokens(item, tokens);
        const inSelectedRoute = showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
        const inSelection    = showAll
                               ? selectedMahalles.has(item.Mahalle)
                               : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

        let shouldShow = false;
        if (showRoute)      shouldShow = inSelectedRoute;
        else if (hasQuery)  shouldShow = matchesFilter && inSelection;
        else                shouldShow = inSelection;

        const passesColorFilter =
          (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

        return shouldShow && passesColorFilter;
      });
      filteredMarkers.forEach(({ marker }) => allPinsLayer.addLayer(marker));
    }

    // -------- Glify sistemi --------
    else {
      if (allPinsLayer) allPinsLayer.clearLayers();
      if (glifyLayer)   glifyLayer.remove();

      const geojsonData = convertToGeoJSON(newData);
      const filteredData = {
        type: "FeatureCollection",
        features: geojsonData.features.filter(feature => {
          const item          = feature.properties;
          const isFixed       = !!item.FixedPhotoPath;
          const inAnyRoute    = routeItemsCache.has(item.ID);
          const matchesFilter = matchItemByTokens(item, tokens);
          const inSelectedRoute = showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
          const inSelection   = showAll
                                ? selectedMahalles.has(item.Mahalle)
                                : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

          let shouldShow = false;
          if (showRoute)      shouldShow = inSelectedRoute;
          else if (hasQuery)  shouldShow = matchesFilter && inSelection;
          else                shouldShow = inSelection;

          const passesColorFilter =
            (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

          return shouldShow && passesColorFilter;
        })
      };

      glifyLayer = L.glify.points({
        map: map,
        data: filteredData,
        size: 10,
        color: function(index, feature) {
          const item = feature.properties;
          if (item.FixedPhotoPath) return { r: 0, g: 1, b: 0 };
          else if (routeItemsCache.has(item.ID)) return { r: 1, g: 0.5, b: 0 };
          else return { r: 1, g: 0, b: 0 };
        },
        opacity: 1,
        click: (e, feature, xy) => {
          const item = feature.properties;
          const [px, py] = Array.isArray(xy)
                          ? xy
                          : [e.containerPoint.x, e.containerPoint.y];
          const latlng = map.containerPointToLatLng(L.point(px, py));

          openPopupWithHandler(latlng, item);
        }
      });

      glifyLayer.addTo(map);
    }

    // Haritayı eski konuma döndür
    DATA = newData;
    map.setView(currentCenter, currentZoom, { animate: false });

    // Listeyi güncelle
    if (!showRoute) renderList(searchBox.value);
  }
  catch (err) {
    console.error('Veri yenileme hatası:', err);
  }
}


/* ================= 7. DB’DEN JSON YÜKLE ===================== */
fetch('/api/records', { credentials: 'include' })
  .then(r => r.json())
  .then(async rows => {
    if (!Array.isArray(rows)) return window.location = '/login.html';
    DATA = rows.filter(r => r.Mahalle && r.ID && r.Lat && r.Lng && r.ArizaID);

    await loadUserRoutesAndItems();

    if (useMarkerSystem) {
      // Marker sistemi
      P_MARKERS = DATA.map(item => createMarkersForItem(item));
      allPinsLayer.clearLayers();
      P_MARKERS.forEach(({ marker }) => allPinsLayer.addLayer(marker));
    } else {
      // Leaflet.glify sistemi
      const geojsonData = convertToGeoJSON(DATA);
      if (!L.glify) {
        console.error("Leaflet.glify eklentisi yüklenmedi!");
        return;
      }
      try {
        glifyLayer = L.glify.points({
          map: map,
          data: geojsonData,
          size: 10,
          color: function(index, feature) {
            const item = feature.properties;
            if (item.FixedPhotoPath) return { r: 0, g: 1, b: 0 };
            else if (routeItemsCache.has(item.ID)) return { r: 1, g: 0.5, b: 0 };
            else return { r: 1, g: 0, b: 0 };
          },
          opacity: 1,
        click: (e, feature, xy) => {
          const item = feature.properties;
          const [px, py] = Array.isArray(xy)
                          ? xy
                          : [e.containerPoint.x, e.containerPoint.y];
          const latlng = map.containerPointToLatLng(L.point(px, py));

          // sadece detay butonu içeren popup
          openPopupWithHandler(latlng, item);
        }
        });
        glifyLayer.addTo(map);
        console.log("glifyLayer oluşturuldu:", glifyLayer);
      } catch (err) {
        console.error("glifyLayer oluşturma hatası:", err);
        return;
      }
    }

    if (window.innerWidth <= 768) initMobileControls(DATA);

    setupUI();
    renderList();
    repaintMarkers();
    setInterval(refreshPins, 15000);
  })
  .catch(err => console.error('Veri çekme hatası:', err));


/* =============== 8. UI KUR ======================= */
function renderList(filter = "") {
  const listContainer = document.getElementById('listContainer');
  const openMahalles = new Set();
  const openSubgroups = new Set();
  document.querySelectorAll('.accordion-header').forEach(header => {
    const content = header.nextElementSibling;
    const mahalle = header.querySelector('.mahalleChk')?.dataset.mahalle;
    if (mahalle && content.style.display === 'block') {
      openMahalles.add(mahalle);
      content.querySelectorAll('.subgroup-header').forEach(sgHeader => {
        const ul = sgHeader.nextElementSibling;
        const sgName = sgHeader.textContent.trim().split(' ').slice(1).join(' ');
        if (ul.style.display === 'block') {
          openSubgroups.add(`${mahalle}:${sgName}`);
        }
      });
    }
  });

  listContainer.innerHTML = "";
  const tokens = getSearchTokens(filter);
  const matches = item => matchItemByTokens(item, tokens);

  const byMahalle = {};
  DATA.filter(matches).forEach(it => {
    (byMahalle[it.Mahalle] = byMahalle[it.Mahalle] || []).push(it);
  });

  Object.keys(byMahalle).sort().forEach(mahalle => {
    const header = document.createElement('div');
    header.className = 'accordion-header';

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'mahalleChk';
    chk.dataset.mahalle = mahalle;
    chk.style.marginRight = '6px';
    chk.checked = selectedMahalles.has(mahalle);

    const icon = document.createElement('i');
    icon.className = 'fas fa-chevron-right';
    icon.style.marginRight = '4px';

    const label = document.createElement('span');
    label.textContent = mahalle;

    header.appendChild(chk);
    header.appendChild(icon);
    header.appendChild(label);

    const content = document.createElement('div');
    content.style.display = openMahalles.has(mahalle) ? 'block' : 'none';
    icon.classList.toggle('fa-chevron-right', !openMahalles.has(mahalle));
    icon.classList.toggle('fa-chevron-down', openMahalles.has(mahalle));

    const subgroups = {};
    byMahalle[mahalle].forEach(it => {
      let sg = 'Genel';
      if (it.ImagePath) {
        const p = it.ImagePath.split('/');
        if (p.length >= 4) sg = p[2];
      }
      (subgroups[sg] = subgroups[sg] || []).push(it);
    });

    Object.keys(subgroups).sort().forEach(raw => {
      const nice = formatSubgroupName(raw);

      const sgHeader = document.createElement('div');
      sgHeader.className = 'subgroup-header';
      sgHeader.innerHTML = `<i class="fas fa-chevron-right"></i> ${nice}`;

      const ul = document.createElement('ul');
      ul.style.display = openSubgroups.has(`${mahalle}:${nice}`) ? 'block' : 'none';
      sgHeader.querySelector('i').classList.toggle('fa-chevron-right', !openSubgroups.has(`${mahalle}:${nice}`));
      sgHeader.querySelector('i').classList.toggle('fa-chevron-down', openSubgroups.has(`${mahalle}:${nice}`));

      subgroups[raw].forEach(it => {
        const li = document.createElement('li');
        li.textContent = `ID: ${it.ArizaID}`;
        li.style.cursor = 'pointer';
        li.onclick = () => {
          map.setView([+it.Lat, +it.Lng], SINGLE_FAULT_ZOOM, { animate: true });
          // Marker
          if (useMarkerSystem) {
            const pm = P_MARKERS.find(m => m.item.ID === it.ID);
            if (pm) {
              pm.marker.openPopup();
            }
          }
          // Glify
          else {
            const latlng = L.latLng(+it.Lat, +it.Lng);   // <‑‑ eksik değişken
            openPopupWithHandler(latlng, it);            // “item” değil “it”
          }
        };
        ul.appendChild(li);
      });

      sgHeader.onclick = () => {
        const ic = sgHeader.querySelector('i');
        const open = ul.style.display === 'block';
        ul.style.display = open ? 'none' : 'block';
        ic.classList.toggle('fa-chevron-right', open);
        ic.classList.toggle('fa-chevron-down', !open);
      };

      content.appendChild(sgHeader);
      content.appendChild(ul);
    });

    chk.onchange = e => {
      const name = e.target.dataset.mahalle;
      if (e.target.checked) {
        selectedMahalles.add(name);
      } else {
        selectedMahalles.delete(name);
      }
      console.log('Checkbox değişti, selectedMahalles:', Array.from(selectedMahalles));
      repaintMarkers();
      e.stopPropagation();
    };

    header.onclick = e => {
      if (e.target.tagName === 'INPUT') return;

      const routeSelect = document.getElementById('routeSelect');
      routeSelect.value = '';
      currentRouteId = null;
      routeLayer.clearLayers();

      const wasOpen = content.style.display === 'block';
      content.style.display = wasOpen ? 'none' : 'block';
      icon.classList.toggle('fa-chevron-right', wasOpen);
      icon.classList.toggle('fa-chevron-down', !wasOpen);

      if (!wasOpen) {
        selectedMahalles.add(mahalle);
        chk.checked = true;
      } else {
        selectedMahalles.delete(mahalle);
        chk.checked = false;
      }
      console.log('Mahalle tıklandı, selectedMahalles:', Array.from(selectedMahalles));
      repaintMarkers();
    };

    listContainer.appendChild(header);
    listContainer.appendChild(content);
  });

  updateMahalleCheckboxes();
}

function setupUI() {
  const menuBtn = document.getElementById('menuToggle');
  const sidebar = document.getElementById('sidebar');
  const searchBox = document.getElementById('searchBox');
  const pinAllCheckbox = document.getElementById('pinAll');

  menuBtn?.addEventListener('click', () => {
    sidebar.classList.toggle('closed');
  });

  pinAllCheckbox.addEventListener('change', () => {
    if (pinAllCheckbox.checked) {
      DATA.forEach(item => selectedMahalles.add(item.Mahalle));
    } else {
      selectedMahalles.clear();
    }
    console.log('All-Pin değişti, selectedMahalles:', Array.from(selectedMahalles));
    updateMahalleCheckboxes();
    repaintMarkers();
  });

  searchBox.addEventListener('input', () => {
    console.log('Arama kutusu değişti, filter:', searchBox.value);
    repaintMarkers();
    renderList(searchBox.value);
  });

  /* ---- Pin düğmesi ------------------------------------ */
  const togglePinSystem = document.createElement('button');
  togglePinSystem.id        = 'togglePinSystem';
  togglePinSystem.className = 'sidebar-btn';
  const updateToggleButton = () => {
    const imgSrc = useMarkerSystem ? 'img/glify.png' : 'img/marker.png';
    const label  = useMarkerSystem ? 'Glify Pin'
                                  : 'Marker Pin';
    togglePinSystem.innerHTML =
      `<img src="${imgSrc}" class="btn-icon" alt="">
      <span>${label}</span>`;
  };
  updateToggleButton();
  togglePinSystem.addEventListener('click', () => {
    useMarkerSystem = !useMarkerSystem;   // sistemi tersine çevir
    updateToggleButton();                 // ikon + metni yenile
    refreshPins();                        // pinleri yeniden çiz
    console.log('Pin sistemi değişti, useMarkerSystem:', useMarkerSystem);
  });
  document.getElementById('sidebar').appendChild(togglePinSystem);


  function repaintMarkers(preserveOpacity = false) {
    const rawFilter = document.getElementById('searchBox').value.trim();
    const tokens    = getSearchTokens(rawFilter);
    const hasQuery  = tokens.length > 0;
    const showAll   = document.getElementById('pinAll').checked;
    const showRoute = !!currentRouteId;

    const showGreen  = document.querySelector('.pin-filter-btn[data-color="green"]').classList.contains('active');
    const showOrange = document.querySelector('.pin-filter-btn[data-color="orange"]').classList.contains('active');
    const showRed    = document.querySelector('.pin-filter-btn[data-color="red"]').classList.contains('active');

    if (useMarkerSystem) {
      allPinsLayer.clearLayers();
      const filteredMarkers = P_MARKERS.filter(({ item }) => {
        const isFixed         = !!item.FixedPhotoPath;
        const inAnyRoute      = routeItemsCache.has(item.ID);
        const matchesFilter   = matchItemByTokens(item, tokens);
        const inSelectedRoute = showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
        const inSelection     = showAll
                                ? selectedMahalles.has(item.Mahalle)
                                : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

        let shouldShow = false;
        if (showRoute)      shouldShow = inSelectedRoute;
        else if (hasQuery)  shouldShow = matchesFilter && inSelection;
        else                shouldShow = inSelection;

        const passesColor = (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

        return shouldShow && passesColor;
      });

      filteredMarkers.forEach(({ marker, item }) => {
        // Şeffaflığı koru
        if (preserveOpacity && routeSelectionMode && selectedArizaIds.includes(item.ID)) {
          marker.setOpacity(0.5);
        } else {
          marker.setOpacity(1);
        }
        allPinsLayer.addLayer(marker);
      });
    } else {
      const geojsonData = convertToGeoJSON(DATA);
      const filteredData = {
        type: "FeatureCollection",
        features: geojsonData.features.filter(feature => {
          const item           = feature.properties;
          const isFixed        = !!item.FixedPhotoPath;
          const inAnyRoute     = routeItemsCache.has(item.ID);
          const matchesFilter  = matchItemByTokens(item, tokens);
          const inSelectedRoute= showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
          const inSelection    = showAll
                                ? selectedMahalles.has(item.Mahalle)
                                : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

          let shouldShow = false;
          if (showRoute)      shouldShow = inSelectedRoute;
          else if (hasQuery)  shouldShow = matchesFilter && inSelection;
          else                shouldShow = inSelection;
          
          const passesColor = (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

          return shouldShow && passesColor;
        })
      };

      if (!glifyLayer) {
        console.error("glifyLayer tanımlı değil!");
        return;
      }

      if (glifyLayer.updateData) glifyLayer.updateData(filteredData);
      else if (glifyLayer.setData) glifyLayer.setData(filteredData);
      else {
        console.error("glifyLayer'da updateData/metod bulunamadı, yeniden oluşturuluyor…");
        glifyLayer.remove();
        glifyLayer = L.glify.points({
          map, data: filteredData, size: 10,
          color: function(i, feature) {
            const it = feature.properties;
            if (it.FixedPhotoPath) return { r: 0, g: 1, b: 0 };
            else if (routeItemsCache.has(it.ID)) return { r: 1, g: 0.5, b: 0 };
            else return { r: 1, g: 0, b: 0 };
          },
          opacity: function(i, feature) {
            // Şeffaflığı koru
            if (preserveOpacity && routeSelectionMode && selectedArizaIds.includes(feature.properties.ID)) {
              return 0.5;
            }
            return 1;
          },
          click: (e, feature, xy) => {
            const item = feature.properties;
            const [px, py] = Array.isArray(xy)
                            ? xy
                            : [e.containerPoint.x, e.containerPoint.y];
            const latlng = map.containerPointToLatLng(L.point(px, py));
            openPopupWithHandler(latlng, item);
          }
        });
        glifyLayer.addTo(map);
      }
    }
  }


  window.repaintMarkers = repaintMarkers;

  function updateMahalleCheckboxes() {
    const show = document.getElementById('pinAll').checked;
    const chks = document.querySelectorAll('.mahalleChk');

    chks.forEach(c => {
      c.style.display = show ? 'inline-block' : 'none';
      c.disabled = !show;
      c.checked = selectedMahalles.has(c.dataset.mahalle);
    });

    console.log('updateMahalleCheckboxes çağrıldı, show:', show, 'checked:', Array.from(chks).map(c => ({ mahalle: c.dataset.mahalle, checked: c.checked })));
  }

  window.updateMahalleCheckboxes = updateMahalleCheckboxes;
  updateMahalleCheckboxes();
}

/* =============== 9. YARDIMCI =============== */
function formatSubgroupName(raw) {
  const lower = raw.toLowerCase();
  if (lower === 'kaldirim') return 'Kaldırım';
  if (lower === 'yol') return 'Yol';
  return lower.charAt(0).toLocaleUpperCase('tr-TR') + lower.slice(1);
}

function openModal(item) {
  console.log(`Opening modal for: PrimaryID=${item.ID}, ArizaID=${item.ArizaID}, Mahalle=${item.Mahalle}, FixedPhotoPath=${item.FixedPhotoPath}`);
  const hasFixed = !!item.FixedPhotoPath;
  const modal = document.getElementById('modal');
  const faultLocation = document.getElementById('faultLocation');
  const gMapsLink = document.getElementById('gMapsLink');
  const cropArea = document.getElementById('cropArea');
  const actionBtn = document.getElementById('actionBtn');
  const imageInput = document.getElementById('imageInput');
  let cropPlaceholder = document.getElementById('cropPlaceholder');

  if (!cropPlaceholder && cropArea) {
    cropPlaceholder = document.createElement('div');
    cropPlaceholder.id = 'cropPlaceholder';
    cropPlaceholder.className = 'placeholder';
    cropPlaceholder.textContent = 'Fotoğraf yüklemek için tıklayın';
    cropArea.appendChild(cropPlaceholder);
  }

  if (!faultLocation || !gMapsLink || !cropArea || !actionBtn || !imageInput || !modal || !cropPlaceholder) {
    console.error('One or more modal elements are missing:', {
      faultLocation, gMapsLink, cropArea, actionBtn, imageInput, modal, cropPlaceholder
    });
    return;
  }

  let step = hasFixed ? -1 : (item.ImagePath ? 0 : 1);
  let croppedOld = null;
  let croppedNew = null;
  let cropper = null;

  faultLocation.textContent = `${item.Mahalle} - ID: ${item.ArizaID}`;
  gMapsLink.href = item.GoogleMapsAdres || "#";
  gMapsLink.style.display = step === 0 ? 'none' : 'block';

  // --- Temiz başlangıç için handler ve input sıfırlaması
  actionBtn.disabled = true;
  actionBtn.onclick = null;
  imageInput.onchange = null;
  imageInput.value = '';

  modal.setAttribute('aria-hidden', 'false');
  modal.style.display = 'flex';
  document.getElementById('closeModal').focus();

  const doClose = () => {
    const active = document.activeElement;
    if (modal.contains(active)) active.blur();
    modal.setAttribute('aria-hidden', 'true');
    modal.style.display = 'none';
    document.removeEventListener('keydown', escHandler);
    if (cropper) cropper.destroy();
    cropper = null;
    actionBtn.disabled = false;
    actionBtn.onclick = null;
    imageInput.onchange = null;
    imageInput.value = '';
    cropArea.innerHTML = '';
    cropPlaceholder.style.display = 'block';
  };

  const escHandler = e => {
    if (e.key === 'Escape') doClose();
  };

  document.getElementById('closeModal').onclick = doClose;
  window.onclick = e => { if (e.target === modal) doClose(); };
  document.addEventListener('keydown', escHandler);

  const makeImageEl = src => {
    const img = document.createElement('img');
    img.src = src;
    if(IS_MOBILE){
      img.style.width = '70%';
    }else{
      img.style.width = '65%';
    }
    img.style.display = 'block';
    return img;
  };

  const startCropper = imgEl => {
    if (cropper) {
      cropper.destroy();
      cropper = null;
    }
    const { naturalWidth: w, naturalHeight: h } = imgEl;
    const shortSide = Math.min(w, h);
    const longSide = Math.max(w, h);
    cropper = new Cropper(imgEl, {
      viewMode: 1,
      aspectRatio: 600/500,
      minCropBoxWidth: shortSide,
      minCropBoxHeight: shortSide,
      maxCropBoxWidth: longSide,
      maxCropBoxHeight: longSide
    });
  };

  // İlk aşama: sabit fotoğraf varsa sadece göster, yoksa ilk kırpma adımına hazırla
  if (hasFixed) {
    cropArea.innerHTML = '';
    cropPlaceholder.style.display = 'none';
    cropArea.appendChild(makeImageEl(item.FixedPhotoPath));
    actionBtn.textContent = 'Fotoğrafı güncelle';
    // Güncelleme akışını isterseniz buraya ekleyebilirsiniz
  } else if (step === 0) {
    cropArea.innerHTML = '';
    cropPlaceholder.style.display = 'none';
    const oldImg = makeImageEl(item.ImagePath);
    cropArea.appendChild(oldImg);
    startCropper(oldImg);
    actionBtn.textContent = 'Hasarlı yeri seç';
  } else {
    cropArea.innerHTML = '';
    cropPlaceholder.style.display = 'block';
    actionBtn.textContent = 'Yeni Fotoğraf Yükle';
  }

  // step akışını doğrudan onclick ile yönet
  actionBtn.disabled = false;
  actionBtn.onclick = () => {
    if (step === 0 || hasFixed) {
      // Yeni foto yükleme aşamasına geç
      cropArea.innerHTML = '';
      cropPlaceholder.style.display = 'none';

      if(hasFixed && step != 1){
        cropArea.innerHTML = '';
        cropPlaceholder.style.display = 'none';
        const oldImg = makeImageEl(item.ImagePath);
        cropArea.appendChild(oldImg);
        startCropper(oldImg);
        actionBtn.textContent = 'Hasarlı yeri seç';
        step = 1;
        return;
      }

      const canvas = cropper.getCroppedCanvas({ width: 600, height: 500 });
      croppedOld = canvas ? canvas.toDataURL() : null;
      cropper.destroy();
      cropper = null;

      step = 1;
      actionBtn.textContent = 'Yeni Fotoğraf Yükle';
      gMapsLink.style.display = 'none';
      actionBtn.onclick = () => imageInput.click();
    }
  };

  // Yeni fotoğraf seçilince
  imageInput.onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      // Yeni fotoğraf için cropper hazırlığı
      if (cropper) {
        cropper.destroy();
        cropper = null;
      }
      cropArea.innerHTML = '';
      cropPlaceholder.style.display = 'none';

      const newImg = makeImageEl(ev.target.result);
      cropArea.appendChild(newImg);
      newImg.onload = () => {
        startCropper(newImg);
        actionBtn.textContent = 'Onarılan yeri seç';
        actionBtn.disabled = false;
        actionBtn.onclick = () => {
          const canvas = cropper.getCroppedCanvas({ width: 600, height: 500 });
          croppedNew = canvas ? canvas.toDataURL() : null;
          cropper.destroy();
          cropper = null;

          actionBtn.disabled = true;
          actionBtn.textContent = 'Kolaj oluşturuluyor…';

          const subgroup = (() => {
            let sg = '';
            if (item.ImagePath) {
              const p = item.ImagePath.split('/');
              if (p.length >= 4) sg = p[2];
            }
            return sg;
          })();

          createCollage(
            croppedOld || item.ImagePath,
            croppedNew,
            item.Mahalle,
            item.ArizaID,
            item.ID,
            subgroup
          );

          imageInput.onchange = null;
          imageInput.value = '';
          doClose();
        };
      };
    };
    reader.readAsDataURL(file);
  };
}


function createCollage(oldSrc, newSrc, mahalle, arizaID, id, subgroup = '') {
  const loadImage = src => new Promise(resolve => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });

  Promise.all([loadImage(oldSrc), loadImage(newSrc)]).then(([oldImg, newImg]) => {
    const canvas = document.getElementById('collageCanvas');
    const ctx = canvas.getContext('2d');
    const w = 600, h = 1000;
    canvas.width = w;
    canvas.height = h;

    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, w, h);

    let oldX = 0, oldY = 0, oldW = 0, oldH = 0;
    if (oldImg) {
      const scale = Math.min(w / oldImg.width, (h / 2) / oldImg.height);
      oldW = oldImg.width * scale;
      oldH = oldImg.height * scale;
      oldX = (w - oldW) / 2;
      oldY = (h / 2 - oldH) / 2;
      ctx.drawImage(oldImg, oldX, oldY, oldW, oldH);
    }

    const nyScale = Math.min(w / newImg.width, (h / 2) / newImg.height);
    const newW = newImg.width * nyScale;
    const newH = newImg.height * nyScale;
    const newX = (w - newW) / 2;
    const newY = h / 2 + (h / 2 - newH) / 2;
    ctx.drawImage(newImg, newX, newY, newW, newH);

    ctx.font = '40px Arial';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const pad = 12;
    const rectH = 52;
    const boardColor = '#00ccff';
    const offset = 12;

    if (oldImg) {
      const txt = 'Önce';
      const tw = ctx.measureText(txt).width;
      const bw = tw + pad * 2;
      const bx = oldX + offset;
      const by = oldY + offset;

      ctx.fillStyle = boardColor;
      ctx.fillRect(bx, by, bw, rectH);

      ctx.fillStyle = 'white';
      ctx.fillText(txt, bx + bw / 2, by + rectH / 2 + 5);
    }

    const txt2 = 'Sonra';
    const tw2 = ctx.measureText(txt2).width;
    const bw2 = tw2 + pad * 2;
    const bx2 = newX + offset;
    const by2 = newY + offset;

    ctx.fillStyle = boardColor;
    ctx.fillRect(bx2, by2, bw2, rectH);

    ctx.fillStyle = 'white';
    ctx.fillText(txt2, bx2 + bw2 / 2, by2 + rectH / 2 + 3);

    ctx.font = '32px Arial';
    ctx.textBaseline = 'bottom';
    const tarih = new Date().toLocaleString('tr-TR');
    const twDate = ctx.measureText(tarih).width;
    ctx.fillStyle = 'white';
    ctx.fillText(tarih, w - twDate - 20, h - 30);

    const dataURL = canvas.toDataURL('image/jpeg');

    // Dosya seçiciyi sıfırla
    const imageInput = document.getElementById('imageInput');
    imageInput.onchange = null;
    imageInput.value = '';

    fetch('/api/save-collage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mahalle, subgroup, id, arizaID, image: dataURL })
    })
      .then(async resp => {
        console.log('Kolaj kaydedildi, imageInput sıfırlanıyor');
        const txt = await resp.text();
        let payload = {};
        try { payload = JSON.parse(txt) } catch {}
        if (!resp.ok || !payload.ok) {
          const msg = payload.error || txt || resp.statusText;
          throw new Error(msg);
        }

        alert('✅ Kolaj sunucuya kaydedildi.');
        const newPath = payload.path;
        const dataItem = DATA.find(d => d.ID === id);
        if (dataItem) dataItem.FixedPhotoPath = newPath;

        if (mobileTempMarker) {

          mobileTempMarker.setIcon(greenPinIcon);
          mobileTempMarker.setOpacity(1);

          const pm = P_MARKERS.find(pm => pm.item.ID === id);
          if (pm) {
            pm.item.FixedPhotoPath = newPath;   // veri uyuşsun
            pm.marker.setIcon(greenPinIcon);
            pm.marker.setOpacity(1);
          }

          repaintMarkers(true);   // ikonlar/filtreler güncellensin
        }



        // Pinleri yenile, ama seçili pinlerin şeffaflığını koru
        // await refreshPinsWithoutReset();
        repaintMarkers(true);
        renderList(document.getElementById('searchBox').value);
      })
      .catch(err => {
        console.error(err);
        alert('⚠️ Sunucu hatası: ' + err.message);
      });
  });
}

async function refreshPinsWithoutReset() {
  try {
    await loadUserRoutesAndItems();
    const rows = await fetch('/api/records', { credentials: 'include' })
      .then(r => r.json());
    if (!Array.isArray(rows)) {
      console.error('API yanıtı dizi değil:', rows);
      return window.location = '/login.html';
    }

    const showGreen  = document.querySelector('.pin-filter-btn[data-color="green"]').classList.contains('active');
    const showOrange = document.querySelector('.pin-filter-btn[data-color="orange"]').classList.contains('active');
    const showRed    = document.querySelector('.pin-filter-btn[data-color="red"]').classList.contains('active');

    const newData = rows.filter(r => r.Mahalle && r.ID && r.Lat && r.Lng && r.ArizaID);
    DATA = newData;

    const searchBox    = document.getElementById('searchBox');
    const pinAllCheckbox = document.getElementById('pinAll');
    const showAll      = pinAllCheckbox.checked;
    const tokens       = getSearchTokens(searchBox.value);
    const hasQuery     = tokens.length > 0;
    const showRoute    = !!currentRouteId;

    if (useMarkerSystem) {
      // Mevcut marker'ların ikonlarını ve şeffaflığını güncelle
      P_MARKERS.forEach(({ marker, item }) => {
        const isFixed = !!item.FixedPhotoPath;
        const inAnyRoute = routeItemsCache.has(item.ID);
        const inSelectedRoute = showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
        const inSelection = showAll
                          ? selectedMahalles.has(item.Mahalle)
                          : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

        let shouldShow = false;
        if (showRoute)      shouldShow = inSelectedRoute;
        else if (hasQuery)  shouldShow = matchItemByTokens(item, tokens) && inSelection;
        else                shouldShow = inSelection;

        const passesColorFilter = (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

        if (shouldShow && passesColorFilter) {
          marker.setIcon(isFixed ? greenPinIcon : (inAnyRoute ? orangePinIcon : redPinIcon));
          // Şeffaflığı kontrol et
          if (routeSelectionMode && selectedArizaIds.includes(item.ID)) {
            marker.setOpacity(0.5);
          } else {
            marker.setOpacity(1);
          }
          if (!allPinsLayer.hasLayer(marker)) allPinsLayer.addLayer(marker);
        } else {
          allPinsLayer.removeLayer(marker);
        }
      });
    } else {
      // Glify sistemi için veriyi güncelle
      if (glifyLayer) {
        glifyLayer.remove();
      }
      const geojsonData = convertToGeoJSON(DATA);
      const filteredData = {
        type: "FeatureCollection",
        features: geojsonData.features.filter(feature => {
          const item = feature.properties;
          const isFixed = !!item.FixedPhotoPath;
          const inAnyRoute = routeItemsCache.has(item.ID);
          const matchesFilter = matchItemByTokens(item, tokens);
          const inSelectedRoute = showRoute && routeCache[currentRouteId] && routeCache[currentRouteId].markerIDs.includes(item.ID);
          const inSelection = showAll
                            ? selectedMahalles.has(item.Mahalle)
                            : (selectedMahalles.size > 0 && selectedMahalles.has(item.Mahalle));

          let shouldShow = false;
          if (showRoute)      shouldShow = inSelectedRoute;
          else if (hasQuery)  shouldShow = matchesFilter && inSelection;
          else                shouldShow = inSelection;

          const passesColorFilter = (isFixed ? showGreen : (inAnyRoute ? showOrange : showRed));

          return shouldShow && passesColorFilter;
        })
      };

      glifyLayer = L.glify.points({
        map: map,
        data: filteredData,
        size: 10,
        color: function(index, feature) {
          const item = feature.properties;
          if (item.FixedPhotoPath) return { r: 0, g: 1, b: 0 };
          else if (routeItemsCache.has(item.ID)) return { r: 1, g: 0.5, b: 0 };
          else return { r: 1, g: 0, b: 0 };
        },
        opacity: function(index, feature) {
          // Şeffaflığı kontrol et
          if (routeSelectionMode && selectedArizaIds.includes(feature.properties.ID)) {
            return 0.5;
          }
          return 1;
        },
        click: (e, feature, xy) => {
          const item = feature.properties;
          const [px, py] = Array.isArray(xy)
                          ? xy
                          : [e.containerPoint.x, e.containerPoint.y];
          const latlng = map.containerPointToLatLng(L.point(px, py));
          openPopupWithHandler(latlng, item);
        }
      });
      glifyLayer.addTo(map);
    }

    // Listeyi güncelle
    if (!showRoute) renderList(searchBox.value);
  } catch (err) {
    console.error('Veri yenileme hatası:', err);
  }
}


/* =============== 10. MOBİL COMBOBOX =============== */
function initMobileControls(items) {
  const neighSel = document.getElementById('neighSelect');
  const idSel    = document.getElementById('idSelect');

  if (!neighSel || !idSel) return;

  /* --------- Mahalle dropdown’u doldur --------- */
  const mahalleSet = [...new Set(items.map(i => i.Mahalle))].sort();
  mahalleSet.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    neighSel.appendChild(opt);
  });

  /* --------- Mahalle seçilince ID listesi --------- */
  neighSel.addEventListener('change', e => {
    idSel.innerHTML = '<option>ID seçiniz…</option>';
    idSel.disabled  = true;

    const mah = e.target.value;
    if (!mah) return;

    items
      .filter(i => i.Mahalle === mah)
      .forEach(i => {
        const o   = document.createElement('option');
        o.value   = i.ID;
        o.textContent = i.ArizaID;
        idSel.appendChild(o);
      });
    idSel.disabled = false;
  });

  /* --------- ID seçilince rota sıfırla + pin göster --------- */
  idSel.addEventListener('change', e => {
    const selID = e.target.value;
    if (!selID) return;

    /* 🔄 1) Varsa mevcut rotayı iptal et --------------------------------- */
    if (currentRouteId) {                       // aktif rota çiziliyorsa
      const routeSelect = document.getElementById('routeSelect'); // rota combobox
      if (routeSelect) routeSelect.value = '';  // “rota seçiniz” konumuna getir
      currentRouteId = null;                    // global bayrağı sıfırla
      if (routeLayer) routeLayer.clearLayers(); // çizili yolu kaldır
      if (typeof repaintMarkers === 'function') repaintMarkers(); // pin renklerini düzelt
    }
    /* 🔄 BLOK SONU ------------------------------------------------------- */

    const found = DATA.find(i => i.ID == selID);
    if (!found) return;

    /* 2) Haritayı seçilen pini odağa alacak şekilde taşı */
    map.setView([+found.Lat, +found.Lng], SINGLE_FAULT_ZOOM, { animate: true });

    /* 3) Marker sistemi veya Glify moduna göre popup/marker işlemleri */
    if (useMarkerSystem) {
      const pm = P_MARKERS.find(m => m.item.ID === found.ID);
      if (pm && map.hasLayer(pm.marker)) {  // ⬅️ marker ekrandaysa
        if (allPinsLayer) allPinsLayer.addLayer(pm.marker);  // garanti
        if (typeof allPinsLayer?.zoomToShowLayer === 'function')
          allPinsLayer.zoomToShowLayer(pm.marker, () => pm.marker.openPopup());
        else
          pm.marker.openPopup();
      }
      else {
        if (mobileTempMarker) map.removeLayer(mobileTempMarker);

        const latlng = L.latLng(+found.Lat, +found.Lng);
        const icon   = found.FixedPhotoPath        ? greenPinIcon
                    : routeItemsCache.has(found.ID) ? orangePinIcon
                    : redPinIcon;

        mobileTempMarker = L.marker(latlng, { icon })
          .addTo(map)
          .on('click', e => openPopupWithHandler(e.latlng, found));

        openPopupWithHandler(latlng, found);
      }
    } else {
      if (mobileTempMarker) map.removeLayer(mobileTempMarker);

      const latlng = L.latLng(+found.Lat, +found.Lng);
      const icon   = found.FixedPhotoPath        ? greenPinIcon
                    : routeItemsCache.has(found.ID) ? orangePinIcon
                    : redPinIcon;

      mobileTempMarker = L.marker(latlng, { icon })
        .addTo(map)
        .on('click', e => openPopupWithHandler(e.latlng, found));

      openPopupWithHandler(latlng, found); // popup’u doğrudan aç
    }
  });

  const routeSelect = document.getElementById('routeSelect');
  if (routeSelect) {
    routeSelect.addEventListener('change', e => {
      const routeId = e.target.value;

      // 🔁 Kullanıcı boş olmayan bir rota seçtiyse, mahalle & ID seçimlerini sıfırla
      if (routeId) {                          // "" değil → gerçekten rota seçildi
        neighSel.value = '';                  // Mahalle dropdown’u başlangıca
        idSel.innerHTML = '<option>ID seçiniz…</option>';
        idSel.disabled  = true;               // ID listesi devre dışı

        /* İsteğe bağlı: Geçici mobil marker’ı kapat, popup’u gizle vs. */
        if (mobileTempMarker) {
          map.removeLayer(mobileTempMarker);
          mobileTempMarker = null;
        }
        map.closePopup();
      }
    });
  }
}

document.getElementById('finishRouteBtn').addEventListener('click', async () => {
  if (!routeSelectionMode || !window._routeMeta) return;

  const resp1 = await fetch('/api/routes', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(window._routeMeta)
  });
  const { ok, routeId } = await resp1.json();
  if (!ok) return alert('Rota oluşturulamadı');

  for (let i = 0; i < selectedArizaIds.length; i++) {
    await fetch(`/api/routes/${routeId}/items`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ariza_id: selectedArizaIds[i],
        sort_order: i
      })
    });
  }

  alert(`Rota #${routeId} oluşturuldu ve ${selectedArizaIds.length} arıza eklendi.`);
  routeSelectionMode = false;
  currentRouteId = routeId;
  document.getElementById('routeModal').style.display = 'none';
  document.getElementById('finishRouteBtn').style.display = 'none'; // Butonu gizle
  selectedArizaIds = []; // Seçili pinleri sıfırla
  await refreshPinsWithoutReset();
  await refreshPins(); // Pinleri yenile, şeffaflığı sıfırla
  await showRouteOnMap(routeId); // Yeni oluşturulan rotayı göster
});

async function openUserMgmt() {
  const userTableBody = document.querySelector('#userTable tbody');
  document.getElementById('userMgmtModal').style.display = 'flex';
  userTableBody.innerHTML = '<tr><td colspan="6">Yükleniyor…</td></tr>';

  const { ok, users } = await fetch('/api/users', { credentials: 'include' }).then(r => r.json());
  if (!ok) return alert('Kullanıcılar yüklenemedi.');

  userTableBody.innerHTML = '';
  const addRow = document.createElement('tr');
  addRow.innerHTML = `
    <td>+</td>
    <td><input type="text" placeholder="Ad Soyad" data-new="name"></td>
    <td><input type="text" placeholder="kullanıcı adı" data-new="username"></td>
    <td>
      <select data-new="role">
        <option value="user">user</option>
        <option value="admin">admin</option>
      </select>
    </td>
    <td><input type="password" placeholder="Şifre" data-new="password"></td>
    <td><button class="add-btn">➕ Ekle</button></td>`;
  userTableBody.appendChild(addRow);
  addRow.querySelector('.add-btn').onclick = async () => {
    const name     = addRow.querySelector('[data-new=name]').value.trim();
    const username = addRow.querySelector('[data-new=username]').value.trim();
    const role     = addRow.querySelector('[data-new=role]').value;
    const password = addRow.querySelector('[data-new=password]').value;
    if (!name || !username || !password)
      return alert('İsim, kullanıcı adı ve şifre zorunlu');
    const res = await fetch('/api/users', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type':'application/json' },
      body: JSON.stringify({ name, username, role, password })
    });
    if (res.ok) {
      alert('Kullanıcı eklendi.');
      openUserMgmt();           // Listeyi tazele
    } else {
      const err = await res.json().catch(()=>({}));
      alert('Ekleme hatası: ' + (err.error || res.statusText));
    }
  };
/* 🔰 EK BLOK SONU ---------------------------------------------- */
  users.forEach(u => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${u.id}</td>
      <td contenteditable data-field="name">${u.name}</td>
      <td contenteditable data-field="username">${u.username}</td>
      <td>
        <select data-field="role">
          <option value="admin"${u.role === 'admin' ? ' selected' : ''}>admin</option>
          <option value="user"${u.role === 'user' ? ' selected' : ''}>user</option>
        </select>
      </td>
      <td>
        <input type="password" data-field="password" placeholder="Yeni şifre…">
      </td>
      <td>
        <button class="save-btn">💾</button>
        <button class="delete-btn">🗑️</button>
      </td>`;
    userTableBody.appendChild(tr);

    tr.querySelector('.save-btn').onclick = async () => {
      const name = tr.querySelector('[data-field=name]').innerText.trim();
      const username = tr.querySelector('[data-field=username]').innerText.trim();
      const role = tr.querySelector('[data-field=role]').value;
      const password = tr.querySelector('[data-field=password]').value;

      const body = { name, username, role };
      if (password) body.password = password;

      const res = await fetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (res.ok) {
        alert('Kullanıcı güncellendi.');
        tr.querySelector('[data-field=password]').value = '';
      } else {
        const err = await res.text();
        alert('Güncelleme hatası: ' + err);
      }
    };

    tr.querySelector('.delete-btn').onclick = async () => {
      if (!confirm(`${r.id} silinsin mi?`)) return;
      console.log(`DELETE isteği gönderiliyor: /api/routes/${r.id}`);
      const res = await fetch(`/api/routes/${r.id}`, {
        method: 'DELETE',
        credentials: 'include'
      });
      console.log(`Yanıt durumu: ${res.status}`);
      if (res.ok) {
        delete routeCache[r.id];
        if (currentRouteId === r.id) {
          currentRouteId = null;
          routeLayer.clearLayers();
        }
        tr.remove();
        openRouteMgmt();
        alert('Silindi');
      } else {
        console.error('Silme başarısız, durum kodu:', res.status);
        alert('Rota silme başarısız');
      }
    };
  });
}

document.getElementById('closeUserMgmt').addEventListener('click', () => {
  closeDialog(document.getElementById('userMgmtModal'), document.getElementById('userIcon'));
});

async function openRouteMgmt() {
  const modal = document.getElementById('routeMgmtModal');
  const routeTableBody = document.querySelector('#routeTable tbody');
  openDialog(modal); // Modal açılırken openDialog kullan
  routeTableBody.innerHTML = '<tr><td colspan="5">Yükleniyor…</td></tr>';

  const { ok, routes } = await fetch('/api/routes', { credentials: 'include' }).then(r => r.json());
  if (!ok) return alert('Rotalar yüklenemedi.');

  routeTableBody.innerHTML = '';
  routes.forEach(r => {
    const startDate = r.start_date ? r.start_date.split('T')[0] : '';
    const endDate = r.end_date ? r.end_date.split('T')[0] : '';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${r.id}</td>
      <td contenteditable data-field="name">${r.name}</td>
      <td>
        <input type="date" data-field="start_date" value="${startDate}">
      </td>
      <td>
        <input type="date" data-field="end_date" value="${endDate}">
      </td>
      <td>
        <button class="view-btn">👁️</button>
        <button class="save-btn">💾</button>
        <button class="delete-btn">🗑️</button>
      </td>
    `;
    routeTableBody.appendChild(tr);

    tr.querySelector('.view-btn').onclick = async () => {
      try {
        currentRouteId = r.id;
        await showRouteOnMap(r.id);
        closeDialog(document.getElementById('routeMgmtModal'), document.getElementById('userIcon')); // Modal kapatılırken closeDialog kullan
      } catch (err) {
        alert(`Rota #${r.id} bulunamadı: ${err.message}`);
      }
    };

    tr.querySelector('.save-btn').onclick = async () => {
      const name = tr.querySelector('[data-field=name]').innerText;
      const start = tr.querySelector('[data-field=start_date]').value;
      const end = tr.querySelector('[data-field=end_date]').value;
      const res = await fetch(`/api/routes/${r.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, start_date: start, end_date: end })
      });
      alert(res.ok ? 'Güncellendi' : 'Güncelleme hatası');
    };

    tr.querySelector('.delete-btn').onclick = async () => {
      if (!confirm(`${r.id} silinsin mi?`)) return;
      console.log(`DELETE isteği gönderiliyor: /api/routes/${r.id}`);
      const res = await fetch(`/api/routes/${r.id}`, {
        method: 'DELETE',
        credentials: 'include'
      });
      console.log(`Yanıt durumu: ${res.status}`);
      if (res.ok) {
        delete routeCache[r.id];
        if (currentRouteId === r.id) {
          currentRouteId = null;
          routeLayer.clearLayers();
        }
        tr.remove();
        openRouteMgmt();
        alert('Silindi');
      } else {
        alert('Rota silme başarısız');
      }
    };
  });
}

document.getElementById('closeRouteMgmt').addEventListener('click', () => {
  closeDialog(document.getElementById('routeMgmtModal'), document.getElementById('userIcon'))
});

document.getElementById('closeProfileModal').addEventListener('click', () => {
  closeDialog(document.getElementById('profileModal'), document.getElementById('userIcon'))
});

document.getElementById('saveProfileBtn').addEventListener('click', async () => {
  const pwd = document.getElementById('profilePassword').value;
  const pwd2 = document.getElementById('profilePasswordConfirm').value;

  if (!pwd) {
    return alert('Yeni şifreyi giriniz.');
  }
  if (pwd !== pwd2) {
    return alert('Şifreler uyuşmuyor.');
  }

  const res = await fetch(`/api/me`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pwd })
  });

  if (res.ok) {
    alert('Şifreniz başarıyla güncellendi.');
    // Şifre alanlarını temizle
    document.getElementById('profilePassword').value = '';
    document.getElementById('profilePasswordConfirm').value = '';
    closeDialog(
      document.getElementById('profileModal'),
      document.getElementById('userIcon')
    );
  } else{
    const err = await res.json();
    alert('Hata: ' + (err.error || res.statusText));
  }
});

function convertToGeoJSON(data) {
  return {
    type: "FeatureCollection",
    features: data.map(item => {
      const lat = parseFloat(item.Lat);
      const lng = parseFloat(item.Lng);
      if (isNaN(lat) || isNaN(lng)) {
        console.warn(`Geçersiz koordinatlar: Lat=${item.Lat}, Lng=${item.Lng}, ID=${item.ID}`);
        return null; // Geçersiz koordinatları atla
      }
      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [lng, lat] // [boylam, enlem]
        },
        properties: item
      };
    }).filter(f => f !== null) // Geçersiz özellikleri filtrele
  };
}

function openPopupWithHandler(latlng, item) {
  const popup = L.popup({ offset: [0, -12] })
    .setLatLng(latlng)
    .setContent(buildPopup(item));

  // ➜ Pop‑up haritaya EKLENMEDEN ÖNCE butonu bağla
  popup.once('add', () => {
    const btn = popup.getElement().querySelector('.detailBtn');
    if (btn) btn.addEventListener('click', () => openModal(item));
  });

  popup.openOn(map);
}

function setPageInert(state) {
  // Sadece body altındaki üst seviye öğelerde çalışıyoruz
  document.querySelectorAll('body > *:not(.modal)').forEach(el =>
    state ? el.setAttribute('inert', '') : el.removeAttribute('inert')
  );
}

function openDialog(modalEl, focusSel = 'input,button,select,textarea,[tabindex]:not([tabindex="-1"])') {
  modalEl.style.display = 'flex';
  modalEl.removeAttribute('aria-hidden');      // ⬅️ kritik
  modalEl.setAttribute('aria-modal', 'true');
  setPageInert(true);

  // ilk odak
  const target = modalEl.querySelector(focusSel) || modalEl;
  target.focus();
}

function closeDialog(modalEl, returnEl = null) {
  modalEl.style.display = 'none';
  modalEl.setAttribute('aria-hidden', 'true');
  modalEl.removeAttribute('aria-modal');
  setPageInert(false);

  // Fokus yönetimi
  if (returnEl) {
    returnEl.focus(); // Fokus belirtilen elemana taşınır
  } else {
    document.getElementById('userIcon')?.focus(); // Varsayılan olarak userIcon'a fokus
  }
}