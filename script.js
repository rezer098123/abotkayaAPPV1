// ===== Firebase config =====
const firebaseConfig = {
  apiKey: "AIzaSyD-_xlqOt3E1on-yKKHcvQbWN5Wj94CAPk",
  authDomain: "abotkayaapp.firebaseapp.com",
  databaseURL: "https://abotkayaapp-default-rtdb.firebaseio.com",
  projectId: "abotkayaapp",
  storageBucket: "abotkayaapp.firebasestorage.app",
  messagingSenderId: "357481858800",
  appId: "1:357481858800:web:f452f96e1659c7e44d6435"
};
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const database = firebase.database();
 
function markInvalid(el) {
  el.classList.remove('valid');
  el.classList.add('invalid');
}

function markValid(el) {
  el.classList.remove('invalid');
  el.classList.add('valid');
}

// -------------------------
// Seller: Approve Order (owner)
// -------------------------
async function sellerApproveOrder(transactionId, orderData) {
  try {
    // Fetch owner & buyer info
    const [ownerSnap, buyerSnap] = await Promise.all([
      database.ref('users/' + orderData.ownerId).once('value'),
      database.ref('users/' + orderData.buyerId).once('value')
    ]);
    const owner = ownerSnap.val() || {};
    const buyer = buyerSnap.val() || {};

    // 🧾 Build delivery record
    const deliveryData = {
      ...orderData,
      status: "WaitingForDriver", // canonical
      type: "delivery",
      ownerAddress: owner.address || orderData.ownerAddress || '',
      ownerPhone: owner.phone || orderData.ownerPhone || '',
      destination: orderData.destination || buyer.address || '',
      buyerAddress: buyer.address || orderData.buyerAddress || '',
      buyerPhone: buyer.phone || orderData.buyerPhone || "",
      movedToDeliveryAt: Date.now()
    };

    // 🗂️ Atomic updates across all relevant nodes
    const updates = {};

    // Appears for drivers to claim
    updates[`pendingDeliveries/${transactionId}`] = deliveryData;

    // Move to buyer & owner deliveries tab
    updates[`deliveries/${orderData.buyerId}/${transactionId}`] = deliveryData;
    updates[`deliveries/${orderData.ownerId}/${transactionId}`] = deliveryData;

    // Update order status for both buyer & owner
    updates[`orders/${orderData.buyerId}/${transactionId}/status`] = "WaitingForDriver";
    updates[`orders/${orderData.ownerId}/${transactionId}/status`] = "WaitingForDriver";

    // Optional: remove from pendingOrders if exists
    updates[`pendingOrders/${transactionId}`] = null;

    await database.ref().update(updates);

    // ✅ Notify buyer
    pushToast(orderData.buyerId, `✅ Your order ${transactionId} was approved and is now waiting for delivery.`);
    pushTimeline(orderData.buyerId, transactionId, `Order approved by seller and sent for delivery.`);
    pushTimeline(orderData.ownerId, transactionId, `Order moved to delivery list.`);

    Swal.fire("Approved", "Order sent to deliveries for buyer, owner, and drivers.", "success");
  } catch (err) {
    console.error(err);
    Swal.fire("Error", err.message || err, "error");
  }
}
// -------------------------
// 🚚 DRIVER CLAIM DELIVERY (“GET”)
// -------------------------
async function driverClaimDelivery(transactionId, deliveryData) {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    Swal.fire('Not Logged In', 'Please log in as a driver to claim deliveries.', 'warning');
    return;
  }

  try {
    // Fetch driver info
    const driverSnap = await database.ref('users/' + uid).once('value');
    const driver = driverSnap.val() || {};

    // Build updated record
    const claimedData = {
      ...deliveryData,
      driverId: uid,
      driverName: driver.name || 'Driver',
      driverPhone: driver.phone || '',
      status: 'NeedAdminApproval', // waiting for admin to confirm
      claimedAt: Date.now()
    };

    const updates = {};

    // Update the master pendingDeliveries record
    updates[`pendingDeliveries/${transactionId}`] = claimedData;

    // Add to driver’s deliveries tab
    updates[`deliveries/${uid}/${transactionId}`] = claimedData;

    // Optionally update buyer & owner delivery status
    if (deliveryData.buyerId)
      updates[`deliveries/${deliveryData.buyerId}/${transactionId}/status`] = 'NeedAdminApproval';
    if (deliveryData.ownerId)
      updates[`deliveries/${deliveryData.ownerId}/${transactionId}/status`] = 'NeedAdminApproval';

    await database.ref().update(updates);

    // Notifications
    if (deliveryData.buyerId)
      pushToast(deliveryData.buyerId, `🚚 A driver has accepted your order ${transactionId}. Waiting for admin approval.`);
    if (deliveryData.ownerId)
      pushToast(deliveryData.ownerId, `🚚 A driver claimed your delivery ${transactionId}. Waiting for admin approval.`);
    pushToast('admin', `🆕 Driver ${driver.name || uid} claimed order ${transactionId} for delivery.`);

    Swal.fire('Delivery Claimed!', 'You have successfully claimed this delivery. Waiting for admin approval.', 'success');
  } catch (err) {
    console.error('Driver claim error:', err);
    Swal.fire('Error', err.message || 'Something went wrong while claiming the delivery.', 'error');
  }
}

// =========================================================
// 🔴 ADMIN DECLINE DELIVERY (Move to Admin History)
// =========================================================
async function declineDeliveryByAdmin(transactionId, data) {
  try {
    const { value: reason } = await Swal.fire({
      title: 'Decline Delivery Request',
      input: 'text',
      inputPlaceholder: 'Enter reason for decline...',
      showCancelButton: true,
      confirmButtonText: 'Decline',
      confirmButtonColor: '#e74c3c'
    });

    if (!reason) return;

    const declined = {
      ...data,
      status: 'DeclinedByAdmin',
      declineReason: reason,
      declinedAt: Date.now(),
      declinedBy: auth.currentUser?.uid || 'admin'
    };

    const updates = {};

    // ✅ Move to adminHistory
    updates[`adminHistory/${transactionId}`] = declined;

    // ✅ Remove from onProcess
    updates[`onProcess/${transactionId}`] = null;

    // ✅ Remove all deliveries (buyer, owner, driver)
    if (data.buyerId) updates[`deliveries/${data.buyerId}/${transactionId}`] = null;
    if (data.ownerId) updates[`deliveries/${data.ownerId}/${transactionId}`] = null;
    if (data.driverId) updates[`deliveries/${data.driverId}/${transactionId}`] = null;

    await database.ref().update(updates);

    // ✅ Add timeline updates
    const message = `❌ Delivery for ${data.product || 'item'} was declined by admin. Reason: ${reason}`;
    if (typeof pushTimeline === 'function') {
      pushTimeline('admin', transactionId, message);
      if (data.ownerId) pushTimeline(data.ownerId, transactionId, message);
      if (data.driverId) pushTimeline(data.driverId, transactionId, message);
      if (data.buyerId) pushTimeline(data.buyerId, transactionId, message);
    }

    // ✅ Send toast notifications
    if (typeof pushToast === 'function') {
      pushToast(data.ownerId, `⚠️ Delivery declined by admin: ${reason}`);
      pushToast(data.driverId, `⚠️ Delivery declined by admin: ${reason}`);
      pushToast(data.buyerId, `⚠️ Order declined by admin: ${reason}`);
    }

    Swal.fire('Declined', 'Delivery moved to Admin History.', 'info');

    // ✅ Refresh admin panel content safely
    if (typeof loadOnProcess === 'function') try { loadOnProcess(); } catch (e) {}
    if (typeof loadAdminHistory === 'function') try { loadAdminHistory(); } catch (e) {}
    updateCartCounts();

  } catch (err) {
    console.error('Decline delivery error:', err);
    Swal.fire('Error', err.message || 'An error occurred while declining delivery.', 'error');
  }
}

// ======================================================
// 🔢 Transaction ID Generators (Category-based counters)
// ======================================================
async function generateTransactionId(type) {
  let prefix, counterKey;
  switch (type) {
    case 'order': prefix = 'ORD'; counterKey = 'orderCounter'; break;
    case 'delivery': prefix = 'DEL'; counterKey = 'deliveryCounter'; break;
    case 'stock': prefix = 'STK'; counterKey = 'stockCounter'; break;
    default: prefix = 'TRX'; counterKey = 'transactionCounter';
  }
  const ref = database.ref('meta/' + counterKey);
  const snap = await ref.once('value');
  let count = snap.val() || 0;
  count++;
  await ref.set(count);
  return prefix + String(count).padStart(3, '0');
}

// ======================================================
// 🧹 Retro-assign Transaction IDs for old records
// ======================================================
async function retroAssignTransactionIds() {
  const paths = [
    { path: 'orders', type: 'order' },
    { path: 'deliveries', type: 'delivery' },
    { path: 'stocks', type: 'stock' },
    { path: 'onProcess', type: 'delivery' },
    { path: 'adminHistory', type: 'transaction' },
    { path: 'transactions', type: 'transaction' }
  ];
  for (const p of paths) {
    const snap = await database.ref(p.path).once('value');
    if (!snap.exists()) continue;
    const updates = {};
    snap.forEach(u => {
      if (p.path === 'orders' || p.path === 'deliveries') {
        u.forEach(item => {
          if (!item.val().transactionId) {
            const id = generateTransactionId(p.type);
            id.then(newId => {
              database.ref(`${p.path}/${u.key}/${item.key}/transactionId`).set(newId);
            });
          }
        });
      } else {
        if (!u.val().transactionId) {
          const id = generateTransactionId(p.type);
          id.then(newId => {
            database.ref(`${p.path}/${u.key}/transactionId`).set(newId);
          });
        }
      }
    });
  }
}
// =========================================================
// 🟢 ADMIN APPROVE DELIVERY (Clean ghost orders & sync properly)
// =========================================================
async function adminApprovePendingDelivery(transactionId, data) {
  try {
    const htmlContent = `
      <div style="text-align:left;line-height:1.6">
        <h3>🚚 Rider Information</h3>
        <p><strong>Name:</strong> ${data.driverName || 'N/A'}</p>
        <p><strong>Phone:</strong> ${data.driverPhone || 'N/A'}</p>
        <hr>
        <h3>🛍️ Buyer Information</h3>
        <p><strong>Name:</strong> ${data.buyerName || 'N/A'}</p>
        <p><strong>Address:</strong> ${data.buyerAddress || 'N/A'}</p>
        <p><strong>Phone:</strong> ${data.buyerPhone || 'N/A'}</p>
        <hr>
        <h3>🏪 Seller Information</h3>
        <p><strong>Name:</strong> ${data.ownerName || 'N/A'}</p>
        <p><strong>Address:</strong> ${data.ownerAddress || 'N/A'}</p>
        <p><strong>Phone:</strong> ${data.ownerPhone || 'N/A'}</p>
        <hr>
        <label><strong>Enter Delivery Payment (₱):</strong></label>
        <input type="number" id="deliveryPaymentInput" class="swal2-input" min="1" placeholder="e.g. 100">
      </div>
    `;

    const { value: deliveryPayment } = await Swal.fire({
      title: 'Approve Delivery',
      html: htmlContent,
      showCancelButton: true,
      confirmButtonText: 'Confirm Approval',
      didOpen: () => {
        const input = Swal.getPopup().querySelector('#deliveryPaymentInput');
        const confirmButton = Swal.getConfirmButton();
        confirmButton.disabled = true;
        input.addEventListener('input', () => {
          const val = Number(input.value);
          confirmButton.disabled = isNaN(val) || val <= 0;
        });
      },
      preConfirm: () => {
        const val = document.getElementById('deliveryPaymentInput').value;
        if (!val || isNaN(val) || Number(val) <= 0) {
          Swal.showValidationMessage('Please enter a valid delivery payment.');
          return false;
        }
        return Number(val);
      }
    });

    if (deliveryPayment === undefined) return; // Cancelled

    const time = Date.now();
    const price = Number(data.price) || 0;
    const qty = Number(data.qty) || 0;
    const deliveryFee = Number(data.deliveryFee) || 0;
    const totalPayment = (price * qty) + deliveryFee + Number(deliveryPayment);

    // ✅ Approved record
    const approved = {
      ...data,
      status: 'ItemOutForDelivery',
      deliveryPayment: Number(deliveryPayment),
      totalPayment,
      approvedAt: time,
      approvedBy: auth.currentUser?.uid || 'admin'
    };

    const updates = {};

    // ✅ Clean up all ghost orders before saving new data
    if (data.buyerId) updates[`orders/${data.buyerId}/${transactionId}`] = null;
    if (data.ownerId) updates[`orders/${data.ownerId}/${transactionId}`] = null;
    if (data.driverId) updates[`orders/${data.driverId}/${transactionId}`] = null;

    // ✅ Clean any pending deliveries (no duplication)
    updates[`pendingDeliveries/${transactionId}`] = null;

    // ✅ Save to onProcess (main record)
    updates[`onProcess/${transactionId}`] = approved;

    // ✅ Sync to deliveries tabs only (no orders)
    if (data.buyerId)
      updates[`deliveries/${data.buyerId}/${transactionId}`] = { ...approved, viewType: 'buyer', movedToDeliveryAt: time };
    if (data.ownerId)
      updates[`deliveries/${data.ownerId}/${transactionId}`] = { ...approved, viewType: 'owner', movedToDeliveryAt: time };
    if (data.driverId)
      updates[`deliveries/${data.driverId}/${transactionId}`] = { ...approved, viewType: 'driver', movedToDeliveryAt: time };

    await database.ref().update(updates);

    // ✅ Push timeline messages
    const timelineMsg = `🚚 Admin approved delivery for "${data.product || 'item'}" — ₱${deliveryPayment} delivery payment. Total ₱${totalPayment.toLocaleString()}`;
    if (typeof pushTimeline === 'function') {
      pushTimeline('admin', transactionId, timelineMsg);
      if (data.buyerId) pushTimeline(data.buyerId, transactionId, timelineMsg);
      if (data.ownerId) pushTimeline(data.ownerId, transactionId, timelineMsg);
      if (data.driverId) pushTimeline(data.driverId, transactionId, timelineMsg);
    }

    // ✅ Toast notifications
    if (typeof pushToast === 'function') {
      pushToast(data.driverId, `📦 Delivery approved — ₱${deliveryPayment} delivery payment.`);
      pushToast(data.ownerId, `📤 Your item ${data.product || ''} is now out for delivery.`);
      pushToast(data.buyerId, `📦 Your order ${data.product || ''} is on the way! Total ₱${totalPayment.toLocaleString()}.`);
    }

    Swal.fire('Approved!', `Delivery approved with ₱${deliveryPayment} payment (Total ₱${totalPayment.toLocaleString()}).`, 'success');

    // ✅ Local cleanup and refresh
    [ordersList, deliveriesList, historyList].forEach(list => list && (list.innerHTML = ""));
    if (typeof loadOnProcess === 'function') loadOnProcess();
    if (typeof loadDeliveries === 'function') loadDeliveries();
    if (typeof loadOrders === 'function') loadOrders(auth.currentUser?.uid);
    if (typeof loadHistory === 'function') loadHistory(auth.currentUser?.uid);

    // ✅ Trigger global refresh for all connected users
    database.ref("refreshTrigger").set(Date.now());

  } catch (err) {
    console.error('Approval error:', err);
    Swal.fire('Error', err.message || 'An error occurred while approving delivery.', 'error');
  }
}



// 🧹 Auto-cleanup older admin logs every 24 hours
function cleanOldAdminLogs() {
  const ref = database.ref('adminActivity');
  ref.once('value', snap => {
    if (!snap.exists()) return;
    const logs = [];
    snap.forEach(c => logs.push({ id: c.key, ...c.val() }));
    logs.sort((a, b) => b.timestamp - a.timestamp);

    if (logs.length > 50) {
      const toRemove = logs.slice(50);
      toRemove.forEach(l => database.ref('adminActivity/' + l.id).remove().catch(() => {}));
    }
  });
}

// Run once per day automatically
setInterval(cleanOldAdminLogs, 24 * 60 * 60 * 1000);

// =========================================================
// 🧹 AUTO-CLEAN GHOST ORDERS (Daily Maintenance)
// =========================================================
async function cleanGhostOrders() {
  try {
    const ordersRef = database.ref('orders');
    const snap = await ordersRef.once('value');
    if (!snap.exists()) return;

    let totalRemoved = 0;
    const updates = {};

    snap.forEach(userNode => {
      userNode.forEach(orderNode => {
        const o = orderNode.val() || {};
        const status = (o.status || '').toLowerCase();

        // 🧾 Define ghost criteria
        const isGhost =
          status.includes('itemoutfordelivery') ||
          status.includes('delivered') ||
          status.includes('completed') ||
          status.includes('done');

        if (isGhost) {
          updates[`orders/${userNode.key}/${orderNode.key}`] = null;
          totalRemoved++;
        }
      });
    });

    if (totalRemoved > 0) {
      await database.ref().update(updates);
      console.log(`🧹 Cleaned ${totalRemoved} ghost order nodes.`);
      // Optional feedback to admin only
      pushToast('admin', `🧹 ${totalRemoved} ghost orders cleaned from database.`);
    }
  } catch (err) {
    console.error('Ghost order cleanup error:', err);
  }
}

// Run once every 24 hours automatically
setInterval(cleanGhostOrders, 24 * 60 * 60 * 1000);

// Also run at startup once (optional)
cleanGhostOrders();

// ===== globals & element references =====
let currentUserRole = "customer"; // can be: customer, farmer, wholesaler, driver, driverIN, driverOUT, admin

let listeners = {}; // store active listener refs to off() them

// UI elements
const loginForm = document.getElementById('loginForm');
const signupForm = document.getElementById('signupForm');
const showSignup = document.getElementById('showSignup');
const showLogin = document.getElementById('showLogin');
const mainApp = document.getElementById('mainApp');
const authSection = document.getElementById('authSection');
const bottomNav = document.getElementById('bottomNav');
const darkToggle = document.getElementById('darkToggle');

const deliverReceiverName = document.getElementById('deliverReceiverName');
const deliverReceiverPhone = document.getElementById('deliverReceiverPhone');

// Profile display
const profileNameDisplay = document.getElementById('profileNameDisplay');
const profileEmailDisplay = document.getElementById('profileEmailDisplay');
const profilePhoneDisplay = document.getElementById('profilePhoneDisplay');
const profileAddressDisplay = document.getElementById('profileAddressDisplay');

// CART UI
const ordersList = document.getElementById('ordersList');
const deliveriesList = document.getElementById('deliveriesList');
const historyList = document.getElementById('historyList');

// Admin CART UI (cards inside cartContent)
const pendingList = document.getElementById('pendingAdminList');
const onProcessList = document.getElementById('onProcessAdminList');
const adminHistoryList = document.getElementById('adminHistoryList');

// Account management UI (admin area)
const adminPendingList = document.getElementById('pendingList');
const adminApprovedList = document.getElementById('approvedList');
const adminBlackList = document.getElementById('blackList');

// Home elements
const tabBuyBtn = document.getElementById('tabBuyBtn');
const tabSellBtn = document.getElementById('tabSellBtn');
const tabDeliverBtn = document.getElementById('tabDeliverBtn');
const homeBuy = document.getElementById('homeBuy');
const homeSell = document.getElementById('homeSell');
const homeDeliver = document.getElementById('homeDeliver');
const homeBuyList = document.getElementById('homeBuyList');
const homeSellList = document.getElementById('homeSellList');
const homeDeliverList = document.getElementById('homeDeliverList');
const homeBuyEmpty = document.getElementById('homeBuyEmpty');
const homeSellEmpty = document.getElementById('homeSellEmpty');
const homeDeliverEmpty = document.getElementById('homeDeliverEmpty');

// Sell inputs
const sellProduct = document.getElementById('sellProduct');
const sellQty = document.getElementById('sellQty');
const sellPrice = document.getElementById('sellPrice');
const sellBtn = document.getElementById('sellBtn');


// Deliver inputs
const deliverProduct = document.getElementById('deliverProduct');
const deliverQty = document.getElementById('deliverQty');
const deliverDestination = document.getElementById('deliverDestination');
const deliverBtn = document.getElementById('deliverBtn');

// Checkout modal elements
const checkoutModal = document.getElementById('checkoutModal');
const checkoutProductInfo = document.getElementById('checkoutProductInfo');
const checkoutQty = document.getElementById('checkoutQty');
const checkoutDestinationWrap = document.getElementById('checkoutDestinationWrap');
const checkoutDestination = document.getElementById('checkoutDestination');
const confirmCheckoutBtn = document.getElementById('confirmCheckoutBtn');
const cancelCheckoutBtn = document.getElementById('cancelCheckoutBtn');
const checkoutMethod = document.getElementById('checkoutMethod'); // if present in DOM

// Buttons
const loginBtn = document.getElementById('loginBtn');
const signupBtn = document.getElementById('signupBtn');
const logoutBtn = document.getElementById('logoutBtn');

// Cart visual / counts
const ordersCountEl = document.getElementById('ordersCount');
const deliveriesCountEl = document.getElementById('deliveriesCount');
const historyCountEl = document.getElementById('historyCount');
const adminPendingCountEl = document.getElementById('adminPendingCount');
const adminOnProcessCountEl = document.getElementById('adminOnProcessCount');
const adminHistoryCountEl = document.getElementById('adminHistoryCount');

// 🧭 Delivery Info Modal Feature
const deliveryInfoBtn = document.getElementById('deliveryInfoBtn');
const deliveryInfoModal = document.getElementById('deliveryInfoModal');
const deliveryInfoText = document.getElementById('deliveryInfoText');
const editDeliveryInfoBtn = document.getElementById('editDeliveryInfoBtn');
const saveDeliveryInfoBtn = document.getElementById('saveDeliveryInfoBtn');
const closeDeliveryInfoBtn = document.getElementById('closeDeliveryInfoBtn');

// ======================================================
// 🟢 BUY TAB DELIVERY INFO (Admin editable + hide nav)
// ======================================================
document.addEventListener("DOMContentLoaded", () => {
  const buyInfoBtn = document.getElementById('buyInfoBtn');
  const buyInfoModal = document.getElementById('buyInfoModal');
  const buyInfoText = document.getElementById('buyInfoText');
  const editBuyInfoBtn = document.getElementById('editBuyInfoBtn');
  const saveBuyInfoBtn = document.getElementById('saveBuyInfoBtn');
  const closeBuyInfoBtn = document.getElementById('closeBuyInfoBtn');
  const bottomNav = document.getElementById('bottomNav'); // ✅ Hide/show nav

  if (!buyInfoBtn) return;

  // Load info from Firebase
  const ref = database.ref('meta/buyInfo');
  ref.on('value', snap => {
    buyInfoText.value = snap.val() || "₱50–₱120 per delivery (depending on location and distance)";
  });

  // ✅ Show modal & hide nav
  buyInfoBtn.addEventListener('click', () => {
    buyInfoModal.classList.remove('hidden');
    buyInfoModal.classList.add('show');
    if (bottomNav) bottomNav.classList.add('hidden');
  });

  // ✅ Close modal & show nav again
  closeBuyInfoBtn.addEventListener('click', () => {
    buyInfoModal.classList.add('hidden');
    buyInfoModal.classList.remove('show');
    if (bottomNav) bottomNav.classList.remove('hidden');
  });

  // Role-based edit control
  auth.onAuthStateChanged(user => {
    if (!user) return;
    database.ref('users/' + user.uid + '/role').once('value').then(snap => {
      const role = snap.val();
      if (role === 'admin') {
        editBuyInfoBtn.classList.remove('hidden');
      } else {
        buyInfoText.setAttribute('readonly', true);
      }
    });
  });

  // Edit button
  editBuyInfoBtn.addEventListener('click', () => {
    buyInfoText.removeAttribute('readonly');
    buyInfoText.focus();
    editBuyInfoBtn.classList.add('hidden');
    saveBuyInfoBtn.classList.remove('hidden');
  });

  // Save button
  saveBuyInfoBtn.addEventListener('click', async () => {
    const newText = buyInfoText.value.trim();
    if (!newText) {
      Swal.fire('Empty', 'Please enter valid info.', 'warning');
      return;
    }
    await database.ref('meta/buyInfo').set(newText);
    Swal.fire('Updated', 'Delivery info saved successfully.', 'success');
    buyInfoText.setAttribute('readonly', true);
    saveBuyInfoBtn.classList.add('hidden');
    editBuyInfoBtn.classList.remove('hidden');
  });
});

// Search boxes (may be optional)
const searchHistoryInput = document.getElementById('searchHistory');
const searchOnProcessInput = document.getElementById('searchOnProcess');

// Activity feed
const activityList = document.getElementById('activityList');
let activityItems = [];

// helpers
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const statusIcons = {
  pending: '<i class="fas fa-hourglass-half"></i>',
  onprocess: '<i class="fas fa-cogs"></i>',
  success: '<i class="fas fa-check-circle"></i>',
  failed: '<i class="fas fa-times-circle"></i>',
  declined: '<i class="fas fa-ban"></i>',
  canceled: '<i class="fas fa-ban"></i>'
};
// Add countdown timers map
let countdownIntervals = {};

// Utility: start countdown for item (5 minutes default)
function startCountdown(uid, id, payload, type="order"){
  const endTime = Date.now() + 5*60*1000; // 5 min
  database.ref('countdowns/'+id).set({ endTime });
  countdownIntervals[id] = setInterval(()=>{
    const remaining = endTime - Date.now();
    if(remaining <= 0){
      clearInterval(countdownIntervals[id]);
      delete countdownIntervals[id];
      if(payload && uid){
        // auto cancel if not approved yet
        database.ref('pendingRequests/'+id).remove();
        database.ref(type==='order'?'orders':'deliveries'+'/'+uid+'/'+id).update({status:'canceled', autoCanceled:true});
        database.ref('history/'+uid+'/'+id).set({...payload, status:'canceled', autoCanceled:true, finishedAt:Date.now()});
        database.ref('adminHistory/'+id).set({...payload, status:'canceled', autoCanceled:true, finishedAt:Date.now()});
      }
    }
  }, 1000);
}
function registerUser(uid, data){
  database.ref('users/'+uid).set({
    ...data,
    creditScore: 100
  });
}

// Utility: format time remaining
function formatRemaining(ms){
  const s = Math.floor(ms/1000);
  const m = Math.floor(s/60);
  const sec = s%60;
  return `${m}:${sec<10?'0'+sec:sec}`;
}
// ===== UI toggles =====
if (showSignup) showSignup.addEventListener('click', ()=> { loginForm?.classList.add('hidden'); signupForm?.classList.remove('hidden'); });
if (showLogin) showLogin.addEventListener('click', ()=> { signupForm?.classList.add('hidden'); loginForm?.classList.remove('hidden'); });

if(localStorage.getItem('ab_dark') === '1') document.body.classList.add('dark');
if (darkToggle) darkToggle.addEventListener('click', ()=> {
  document.body.classList.toggle('dark');
  localStorage.setItem('ab_dark', document.body.classList.contains('dark') ? '1' : '0');
});
// Auto-fill Apply Name
auth.onAuthStateChanged(user => {
  if (user) {
    const nameInput = document.getElementById('applyName');

    // 🟢 Auto-fill the "Full Name" field
    database.ref('users/' + user.uid + '/name').once('value').then(snap => {
      if (nameInput) nameInput.value = snap.val() || user.displayName || '';
    });

    // 📬 Load inbox for every logged-in user
    loadInbox();

    // 🧩 Check if the user is an admin and load badge dots
    database.ref('users/' + user.uid + '/role').once('value').then(roleSnap => {
      const role = roleSnap.val();
      if (role === 'admin') {
        updateAdminDots(); // 🔴 Start listening to Firebase for badge counts
      }
    });
  }
});
// ✅ Safe Real-time Admin Badge Updater
function updateAdminDots() {
  // Make sure admin tab exists before updating
  const appsDot = document.getElementById('dot-applications');
  if (!appsDot) {
    console.warn('Admin dots not loaded yet, retrying...');
    setTimeout(updateAdminDots, 800);
    return;
  }

  // Clean up old listeners if they exist
  const refs = [
    'users', 'reports', 'applications', 'stocks', 'deliveries', 'transactions'
  ];
  refs.forEach(path => database.ref(path).off('value'));

  // --- Pending Accounts ---
  database.ref('users').on('value', snap => {
    let pendingCount = 0;
    snap.forEach(child => {
      if (child.val().status === 'pending') pendingCount++;
    });
    updateDot('dot-pending', pendingCount);
  });

  // --- Reports ---
  database.ref('reports').on('value', snap => {
    const count = snap.exists() ? snap.numChildren() : 0;
    updateDot('dot-reports', count);
  });

  // --- Applications ---
  database.ref('applications').on('value', snap => {
    let appCount = 0;
    snap.forEach(child => {
      if (child.val().status === 'pending') appCount++;
    });
    updateDot('dot-applications', appCount);
  });

  // --- Stocks ---
  database.ref('stocks').on('value', snap => {
    let stockCount = 0;
    snap.forEach(child => {
      if (child.val().status === 'pending') stockCount++;
    });
    updateDot('dot-stock', stockCount);
  });

  // --- Deliveries ---
  database.ref('deliveries').on('value', snap => {
    let deliveryCount = 0;
    snap.forEach(child => {
      const s = child.val().status;
      if (s === 'for pickup' || s === 'on delivery') deliveryCount++;
    });
    updateDot('dot-delivery', deliveryCount);
  });

  // --- Transactions ---
  database.ref('transactions').on('value', snap => {
    let processCount = 0, transCount = 0;
    snap.forEach(child => {
      const s = child.val().status;
      if (s === 'processing' || s === 'review') processCount++;
      if (s === 'completed') transCount++;
    });
    updateDot('dot-process', processCount);
    updateDot('dot-transactions', transCount);
  });
}


// ✅ Tab highlight logic (no hiding)
function setupApplyTabs() {
  const applyTabBtn = document.getElementById('applyTabBtn');
  const inboxTabBtn = document.getElementById('inboxTabBtn');

  if (applyTabBtn && inboxTabBtn) {
    applyTabBtn.onclick = () => {
      applyTabBtn.classList.add('active');
      inboxTabBtn.classList.remove('active');
    };

    inboxTabBtn.onclick = () => {
      inboxTabBtn.classList.add('active');
      applyTabBtn.classList.remove('active');
      loadInbox();
    };
  }
}


// ===== AUTH =====
if (signupBtn) signupBtn.addEventListener('click', ()=> {
  const nameEl = document.getElementById('signupName');
  const emailEl = document.getElementById('signupEmail');
  const passEl = document.getElementById('signupPassword');
  const phoneEl = document.getElementById('signupPhone');
  const addressEl = document.getElementById('signupAddress');
  const reasonEl = document.getElementById('signupReason');
  const roleEl = document.getElementById('signupRole');

  const name = nameEl.value.trim();
  const email = emailEl.value.trim();
  const pass = passEl.value;
  const phone = phoneEl.value.trim();
  const address = addressEl.value.trim();
  const reason = reasonEl.value.trim();
  const role = roleEl.value;

  let hasError = false;

  // 🔴 Required fields check (red highlight)
  [
    [nameEl, name],
    [emailEl, email],
    [passEl, pass],
    [phoneEl, phone],
    [addressEl, address],
    [reasonEl, reason]
  ].forEach(([el, value]) => {
    if (!value) {
      markInvalid(el);
      hasError = true;
    } else {
      markValid(el);
    }
  });

  if (hasError) {
    Swal.fire('Error', 'All fields required', 'error');
    return;
  }

  // 🔐 Password rules
  const passwordRegex = /^(?=.*[0-9])(?=.*[!@#$%^&*])/;

  if (pass.length < 6 || !passwordRegex.test(pass)) {
    markInvalid(passEl);
    Swal.fire(
      'Invalid Password',
      'Password must be at least 6 characters and contain a number and a special character.',
      'warning'
    );
    return;
  } else {
    markValid(passEl);
  }

  // ✅ Create account
  auth.createUserWithEmailAndPassword(email, pass)
    .then(cred => {
      return database.ref('users/' + cred.user.uid).set({
        name,
        email,
        phone,
        address,
        reason,
        role,
        status: 'pending',
        createdAt: Date.now(),
        creditScore: 100
      });
    })
    .then(() => {
      Swal.fire('Registered', 'Wait for admin approval', 'success');
      signupForm?.classList.add('hidden');
      loginForm?.classList.remove('hidden');
    })
    .catch(err => Swal.fire('Error', err.message, 'error'));
});

// ✅ separate block for login
if (loginBtn) loginBtn.addEventListener('click', ()=> {
  const email = document.getElementById('loginEmail').value.trim();
  const pass = document.getElementById('loginPassword').value;
  auth.signInWithEmailAndPassword(email, pass)
    .then(cred=>{
      database.ref('users/'+cred.user.uid).once('value').then(snap=>{
        const user = snap.val();
        if(!user){ Swal.fire('Error','No account record','error'); auth.signOut(); return; }
        if(user.status !== 'approved'){ auth.signOut(); Swal.fire('Not Approved','Your account is still pending approval','warning'); return; }
        currentUserRole = user.role || 'customer';
        showAppForUser(user);
      });
    })
    .catch(err=> Swal.fire('Error', err.message, 'error'));
});

auth.onAuthStateChanged(user=>{
  if(user){
    database.ref('users/'+user.uid).once('value').then(snap=>{
      const u = snap.val();
      if(u){
        if(u.status === 'approved'){
          currentUserRole = u.role || 'customer';
          showAppForUser(u);
        } 
        else if(u.status === 'blacklisted'){
          Swal.fire(
            'Blocked',
            'Your account has been blacklisted. Please contact support.',
            'error'
          ).then(()=>{
            auth.signOut();
            showSignedOut();
          });
        } 
        else {
          // pending, declined, or anything else
          auth.signOut();
          showSignedOut();
        }
      } else {
        auth.signOut();
        showSignedOut();
      }
    }).catch(()=> showSignedOut());
  } else {
    showSignedOut();
  }
});

if (logoutBtn) logoutBtn.addEventListener('click', ()=> {
  Swal.fire({
    title:'Logout?',
    icon:'warning',
    showCancelButton:true,
    confirmButtonText:'Logout'
  }).then(res=>{
    if(res.isConfirmed){
      Object.keys(listeners).forEach(k => { try{ listeners[k].off(); } catch(e){} });
      listeners = {};
      auth.signOut();
      showSignedOut();
    }
  });
});

function showSignedOut(){
  authSection?.classList.remove('hidden');
  mainApp?.classList.add('hidden');
  bottomNav?.classList.add('hidden');
  loginForm?.classList.remove('hidden');
  signupForm?.classList.add('hidden');
}

function showAppForUser(u) {
  authSection?.classList.add('hidden');
  mainApp?.classList.remove('hidden');
  bottomNav?.classList.remove('hidden');
  setTimeout(() => {
    mainApp.classList.add('show');
    bottomNav.classList.add('show');
  }, 20);

  const role = (u.role || 'customer').toLowerCase();
  currentUserRole = role;

  // --- Cache elements ---
  const cartNav = document.getElementById('cartNav');
  const applyNav = document.getElementById('applyNav');
  const adminNav = document.getElementById('adminNav');
  const tabBuyBtn = document.getElementById('tabBuyBtn');
  const tabSellBtn = document.getElementById('tabSellBtn');
  const tabDeliverBtn = document.getElementById('tabDeliverBtn');

  // --- Hide all by default (avoid flicker)
  if (cartNav) cartNav.classList.add('hidden');
  if (applyNav) applyNav.classList.add('hidden');
  if (adminNav) adminNav.classList.add('hidden');
  if (tabBuyBtn) tabBuyBtn.style.display = 'none';
  if (tabSellBtn) tabSellBtn.style.display = 'none';
  if (tabDeliverBtn) tabDeliverBtn.style.display = 'none';

  // --- Role-based immediate visibility ---
  switch (role) {
    case 'admin':
      if (adminNav) adminNav.classList.remove('hidden'); // ✅ Show admin panel
      if (tabBuyBtn) tabBuyBtn.style.display = '';       // ✅ Admin can Buy
      if (tabSellBtn) tabSellBtn.style.display = 'none'; // 🚫 Hide Sell
      if (tabDeliverBtn) tabDeliverBtn.style.display = 'none'; // 🚫 Hide Deliver
      if (cartNav) cartNav.classList.add('hidden');      // 🚫 Hide Cart
      if (applyNav) applyNav.classList.add('hidden');    // 🚫 Hide Apply
      // Run once immediately when admin panel loads
checkExpiredStocks();

      break;

    case 'farmer':
      if (tabSellBtn) tabSellBtn.style.display = '';     // ✅ Farmer can Sell
      if (cartNav) cartNav.classList.remove('hidden');   // ✅ Farmer has Cart
      break;

    case 'customer':
      if (tabBuyBtn) tabBuyBtn.style.display = '';       // ✅ Customer can Buy
      if (applyNav) applyNav.classList.remove('hidden'); // ✅ Show Apply
      if (cartNav) cartNav.classList.remove('hidden');   // ✅ Has Cart
      break;

    case 'wholesaler':
      if (tabBuyBtn) tabBuyBtn.style.display = '';       // ✅ Can Buy
      if (tabSellBtn) tabSellBtn.style.display = '';     // ✅ Can Sell
      if (cartNav) cartNav.classList.remove('hidden');   // ✅ Has Cart
      break;

    case 'driver':
    case 'driverin':
    case 'driverout':
      if (tabDeliverBtn) tabDeliverBtn.style.display = ''; // ✅ Deliver tab
      if (cartNav) cartNav.classList.remove('hidden');     // ✅ Has Cart
      break;

    default:
      if (tabBuyBtn) tabBuyBtn.style.display = '';
      if (tabSellBtn) tabSellBtn.style.display = '';
      if (tabDeliverBtn) tabDeliverBtn.style.display = '';
      if (cartNav) cartNav.classList.remove('hidden');
      
  }



  // --- Continue normal setup ---
  setupRoleUI(u.role || 'customer');
loadStocksAndSellList(auth.currentUser?.uid);


  const uid = auth.currentUser?.uid;
  if (uid) {
    loadCart(uid);
    loadProfile(uid);
    loadStocksAndSellList(uid);
  }

  if (role === 'admin') {
    loadAccounts();
    loadAdminTabs();
    retroAssignTransactionIds();
  }

  loadProfile(uid);
  setupApplyForm(u);

  if (deliverDestination && u.address) {
    deliverDestination.value = u.address;
    deliverDestination.readOnly = true;
  }
loadUserGameRecords(auth.currentUser.uid).then(console.log);

  initActivityFeedAuto();
  setupDeliveryRealtimeListeners();
}

function setupRoleUI(role) {
  // 🔹 Normalize sub-driver roles
  role = role ? role.toLowerCase() : 'customer';
  if (role === 'driverin' || role === 'driverout') role = 'driver';

  currentUserRole = role;

  // --- Cached navs ---
  const adminNav = document.getElementById('adminNav');
  const cartNav = document.getElementById('cartNav');
  const applyNav = document.getElementById('applyNav');

  // Hide all first
  if (adminNav) adminNav.classList.add('hidden');
  if (cartNav) cartNav.classList.add('hidden');
  if (applyNav) applyNav.classList.add('hidden');

  // --- Hide or show per role ---
  $$('.admin-only').forEach(el => el.style.display = role === 'admin' ? '' : 'none');
  $$('.driver-only').forEach(el => {
    el.style.display = (role === 'driver' || role === 'admin') ? '' : 'none';
  });

  // Reset all tabs
  [tabBuyBtn, tabSellBtn, tabDeliverBtn].forEach(btn => btn?.classList.remove('active'));

  // --- Role-specific tab visibility ---
  if (role === 'farmer') {
    tabBuyBtn.style.display = 'none';
    tabSellBtn.style.display = '';
    tabDeliverBtn.style.display = 'none';
    if (cartNav) cartNav.classList.remove('hidden'); // ✅ Farmer has Cart
  }

  else if (role === 'customer') {
    tabBuyBtn.style.display = '';
    tabSellBtn.style.display = 'none';
    tabDeliverBtn.style.display = 'none';
    if (applyNav) applyNav.classList.remove('hidden'); // ✅ Apply visible
    if (cartNav) cartNav.classList.remove('hidden');   // ✅ Cart visible
loadStocksAndSellList(auth.currentUser?.uid);

  }

  else if (role === 'wholesaler') {
    tabBuyBtn.style.display = '';
    tabSellBtn.style.display = '';
    tabDeliverBtn.style.display = 'none';
    if (cartNav) cartNav.classList.remove('hidden');   // ✅ Cart visible
loadStocksAndSellList(auth.currentUser?.uid);

  }

  else if (role === 'driver') {
    tabBuyBtn.style.display = 'none';
    tabSellBtn.style.display = 'none';
    tabDeliverBtn.style.display = '';
    if (cartNav) cartNav.classList.remove('hidden');   // ✅ Cart visible
    initDriverDeliverScreen();
  }

else if (role === 'admin') {
  // ✅ Admin sees only BUY tab
  if (adminNav) adminNav.classList.remove('hidden');
  tabBuyBtn.style.display = '';        // ✅ Show Buy
  tabSellBtn.style.display = 'none';   // 🚫 Hide Sell
  tabDeliverBtn.style.display = 'none';// 🚫 Hide Deliver

  if (cartNav) cartNav.classList.add('hidden');   // Hide Cart
  if (applyNav) applyNav.classList.add('hidden'); // Hide Apply

  // 🟢 Always show HOME page with Buy tab active
  showPage('homeContent');
  $$('#homeContent .home-section').forEach(s => s.classList.add('hidden'));
  document.getElementById('homeBuy')?.classList.remove('hidden');

  // Activate Buy tab button
  tabBuyBtn?.classList.add('active');
  tabSellBtn?.classList.remove('active');
  tabDeliverBtn?.classList.remove('active');

loadStocksAndSellList(auth.currentUser?.uid);

}




  else {
    // Default fallback
    tabBuyBtn.style.display = '';
    tabSellBtn.style.display = '';
    tabDeliverBtn.style.display = '';
  }

  // ===== Page Landing per role =====
  if (role === 'farmer') {
    showPage('homeContent');
    $$('#homeContent .home-section').forEach(s => s.classList.add('hidden'));
    document.getElementById('homeSell')?.classList.remove('hidden');
    tabSellBtn?.classList.add('active');
  }
  else if (role === 'customer' || role === 'wholesaler') {
    showPage('homeContent');
    $$('#homeContent .home-section').forEach(s => s.classList.add('hidden'));
    document.getElementById('homeBuy')?.classList.remove('hidden');
    tabBuyBtn?.classList.add('active');
  }
  else if (role === 'driver') {
    showPage('homeContent');
    $$('#homeContent .home-section').forEach(s => s.classList.add('hidden'));
    document.getElementById('homeDeliver')?.classList.remove('hidden');
    tabDeliverBtn?.classList.add('active');
  }
  else if (role === 'admin') {
    showPage('adminContent');
    loadAccounts();
    loadAdminTabs();
    loadReports();
    attachAdminTabHandlers();
  }

  // 🔹 Attach handlers
  attachNavHandlers();
  attachHomeTabHandlers();
  attachCartTabHandlers();
  attachCartVisualHandlers();
}


// =========================================================
// 🚚 DRIVER DELIVERY MANAGEMENT
// =========================================================
function initDriverDeliverScreen() {
  const deliverSection = document.getElementById('homeDeliver');
  if (!deliverSection) return;

  deliverSection.innerHTML = `
    <h2>Driver Delivery Management</h2>
    <div id="driverCheckPanel" class="auth-panel">
      <button id="driverCheckInBtn" class="cta-button small">Check In</button>
      <button id="driverCheckOutBtn" class="cta-button small outline">Check Out</button>
    </div>
    <div class="auth-panel">
      <h3>Available Deliveries</h3>
      <div id="driverDeliveryList" class="list-wrapper"></div>
    </div>
  `;

  const uid = auth.currentUser?.uid;
  const userRef = database.ref('users/' + uid);
  const checkInBtn = document.getElementById('driverCheckInBtn');
  const checkOutBtn = document.getElementById('driverCheckOutBtn');
  const listDiv = document.getElementById('driverDeliveryList');

  if (!uid || !checkInBtn || !checkOutBtn) return;

  // Load current role to set initial button states
  userRef.once('value').then(snap => {
    const u = snap.val() || {};
    updateDriverButtonState(u.role || 'driver');
  });

  // --- Button Handlers ---
  checkInBtn.onclick = () => {
    updateDriverRole('DriverIN', userRef, listDiv);
  };

  checkOutBtn.onclick = () => {
    updateDriverRole('DriverOUT', userRef, listDiv);
  };

  // Initial load of deliveries
  loadDriverDeliveryList(listDiv);

  // Schedule daily reset
  resetDriverRolesDaily();
}

// =========================================================
// 🔧 Update driver role + refresh UI
// =========================================================
function updateDriverRole(newRole, userRef, listDiv) {
  userRef.update({ role: newRole, updatedAt: Date.now() }).then(() => {
    Swal.fire('Status Updated', `You are now ${newRole}`, 'success');
    setupRoleUI(newRole);
    updateDriverButtonState(newRole);
    loadDriverDeliveryList(listDiv);
  });
}

// =========================================================
// 🔁 Enable / disable Check In / Out buttons depending on role
// =========================================================
function updateDriverButtonState(role) {
  const checkInBtn = document.getElementById('driverCheckInBtn');
  const checkOutBtn = document.getElementById('driverCheckOutBtn');
  if (!checkInBtn || !checkOutBtn) return;

  const r = role.toLowerCase();
  if (r === 'driverin') {
    checkInBtn.disabled = true;
    checkOutBtn.disabled = false;
  } else if (r === 'driverout') {
    checkInBtn.disabled = false;
    checkOutBtn.disabled = true;
  } else {
    checkInBtn.disabled = false;
    checkOutBtn.disabled = false;
  }
}

// =========================================================
// 🔄 Reset all DriverIN/DriverOUT back to Driver once daily
// =========================================================
function resetDriverRolesDaily() {
  const today = new Date().toDateString();
  const lastReset = localStorage.getItem('lastDriverReset');
  if (lastReset === today) return;

  database.ref('users').once('value', snap => {
    snap.forEach(child => {
      const u = child.val();
      if (!u?.role) return;
      const r = u.role.toLowerCase();
      if (r === 'driverin' || r === 'driverout') {
        database.ref('users/' + child.key + '/role').set('Driver');
      }
    });
  });

  localStorage.setItem('lastDriverReset', today);
}

// =========================================================
// 🚚 LOAD DRIVER DELIVERY LIST (DriverIN & DRIVEROUT)
// =========================================================
function loadDriverDeliveryList(container) {
  const uid = auth.currentUser?.uid;
  if (!uid || !container) return;

  database.ref("users/" + uid).once("value").then(async (userSnap) => {
    const user = userSnap.val() || {};
    const role = (user.role || "").toLowerCase();
    const ref = database.ref("pendingDeliveries");

    // 🟢 DRIVERIN: Available deliveries to claim
    if (role === "driverin") {
      ref.on("value", async (snap) => {
        container.innerHTML = "";
        if (!snap.exists()) {
          container.innerHTML = `<div class="empty-state">No available deliveries right now.</div>`;
          return;
        }

        for (const [id, d] of Object.entries(snap.val())) {
          if (d.status !== "WaitingForDriver") continue;

          const price = Number(d.price) || 0;
          const qty = Number(d.qty) || 0;
          const total = price * qty;

          const card = document.createElement("div");
          card.className = "delivery-card";
          card.innerHTML = `
            <div class="product-info">
              <div class="product-row">
                <strong>${d.product || "Unknown Item"}</strong>
                <span class="badge">${qty} KG</span>
              </div>
              <div class="product-row">
                <span class="badge price">₱${total.toLocaleString()}</span>
                <span class="badge stock">Owner: ${d.ownerName || "N/A"}</span>
              </div>
              <p><small>₱${price.toLocaleString()} per KG × ${qty}KG</small></p>
              <p><small><strong>FROM:</strong> ${d.ownerAddress || "N/A"}</small></p>
              <p><small><strong>TO:</strong> ${d.destination || "N/A"}</small></p>
              <p><small>Status: ${d.status || "Pending"}</small></p>
            </div>
            <div class="card-actions">
              <button class="cta-button small" id="get-${id}">GET</button>
            </div>
          `;

          // 🟢 GET Button logic
          const getBtn = card.querySelector(`#get-${id}`);
          getBtn.onclick = async () => {
            const res = await Swal.fire({
              title: "Accept this delivery?",
              icon: "question",
              showCancelButton: true,
              confirmButtonText: "Yes, Get It",
            });

            if (!res.isConfirmed) return;

            const updated = {
              ...d,
              driverId: uid,
              driverName: user.name || "Driver",
              driverPhone: user.phone || "",
              status: "NeedAdminApproval",
              acceptedAt: Date.now(),
            };

            // Update the item status in pendingDeliveries
            await database.ref("pendingDeliveries/" + id).set(updated);

            if (d.buyerId)
              pushToast(d.buyerId, `🚚 Your order for ${d.product} has been picked by a driver.`);
            if (d.ownerId)
              pushToast(d.ownerId, `🚚 A driver has accepted to deliver ${d.product}.`);

            Swal.fire("Accepted", "Delivery is now waiting for admin approval.", "success");
          };

          container.appendChild(card);
        }
      });
    }

    // 🔵 DRIVEROUT: Deliveries claimed by this driver (NeedAdminApproval)
    else if (role === "driverout") {
      ref.on("value", async (snap) => {
        container.innerHTML = "";
        if (!snap.exists()) {
          container.innerHTML = `<div class="empty-state">No deliveries claimed yet.</div>`;
          return;
        }

        for (const [id, d] of Object.entries(snap.val())) {
          // Only show deliveries claimed by this driver
          if (d.driverId !== uid || d.status !== "NeedAdminApproval") continue;

          const price = Number(d.price) || 0;
          const qty = Number(d.qty) || 0;
          const total = price * qty;

          const card = document.createElement("div");
          card.className = "delivery-card";
          card.innerHTML = `
            <div class="product-info">
              <div class="product-row">
                <strong>${d.product || "Delivery Item"}</strong>
                <span class="badge">${qty} KG</span>
              </div>
              <div class="product-row">
                <span class="badge price">₱${total.toLocaleString()}</span>
                <span class="badge stock">Owner: ${d.ownerName || "N/A"}</span>
              </div>
              <p><small>₱${price.toLocaleString()} per KG × ${qty}KG</small></p>
              <p><small><strong>FROM:</strong> ${d.ownerAddress || "N/A"}</small></p>
              <p><small><strong>TO:</strong> ${d.destination || "N/A"}</small></p>
              <p><em>📞 Phone numbers hidden until admin approval.</em></p>
              <p><small>Status: ${d.status || "NeedAdminApproval"}</small></p>
            </div>
          `;

          // ❌ No GET or action buttons — driver just waits for admin
          container.appendChild(card);
        }
      });
    }

    // 🚫 No delivery role
    else {
      container.innerHTML = `<div class="empty-state">You have no delivery access.</div>`;
    }
  });
}

// =========================================================
// 🚚 DRIVER: ACCEPT DELIVERY (moves to onProcess)
// =========================================================
function driverAcceptDelivery(id, deliveryData) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;

  database.ref('users/' + uid).once('value').then(snap => {
    const user = snap.val() || {};

    const updated = {
      ...deliveryData,
      driverId: uid,
      driverName: user.name || 'Driver',
      driverPhone: user.phone || '',
      status: 'WaitForAdminApproval',
      acceptedAt: Date.now()
    };

    // ✅ Move delivery to /onProcess/
    database.ref('onProcess/' + id).set(updated).then(() => {
      // 🧹 Remove from pendingDeliveries
      database.ref('pendingDeliveries/' + id).remove();
      Swal.fire('Accepted', 'Waiting for Admin approval.', 'success');
    });
  });
}

// ===== Navigation Helpers =====
function attachNavHandlers() {
  const navs = document.querySelectorAll('.bottom-nav .nav-btn');
  navs.forEach(btn => {
    btn.onclick = () => {
      const page = btn.dataset.page;
      showPage(page);

      // 🧩 Cart page handling
      if (page === 'cartContent') {
        if (currentUserRole === 'admin') loadAdminTabs();
        else loadCart(auth.currentUser?.uid);
      }

      // 🧩 Admin accounts page
      if (page === 'adminContent') loadAccounts();

      // 🧩 Tabs inside the cart (like deliveries, history, etc.)
      if (page === 'onProcessTab' || page === 'adminHistoryTab' || page === 'deliveriesTab') {
        loadAdminTabs();
        showPage('cartContent');

        const allTabs = document.querySelectorAll('#cartContent .tab-card');
        const targetTabBtn = Array.from(allTabs).find(b => b.dataset.tab === page);

        if (targetTabBtn) {
          // ✅ If the deliveries tab is clicked, activate ALL tabs
          if (targetTabBtn.dataset.tab === 'deliveriesTab') {
            allTabs.forEach(b => b.classList.add('active'));
          } else {
            // Otherwise, activate only the selected tab
            allTabs.forEach(b => b.classList.remove('active'));
            targetTabBtn.classList.add('active');
          }

          // Update the content for the selected tab
          activateCartTab(targetTabBtn.dataset.tab);
        }
      }
    };
  });
}

function setupApplyForm(user) {
  const nameInput = document.getElementById('applyName');
  const reasonInput = document.getElementById('applyReason');
  const submitBtn = document.getElementById('applySubmitBtn');

  if (!submitBtn) return; // safety guard

  // 🔹 Auto-fill name from Firebase or Auth user
  if (nameInput) {
    if (user?.displayName) {
      nameInput.value = user.displayName;
    } else if (user?.uid) {
      database.ref('users/' + user.uid + '/name').once('value').then(snap => {
        nameInput.value = snap.val() || '';
      });
    }
  }

  // ⛔ Avoid double-binding
  if (submitBtn.dataset.bound === 'true') return;
  submitBtn.dataset.bound = 'true';

  // ✅ Click event handler
  submitBtn.addEventListener('click', async () => {
    const uid = auth.currentUser?.uid || user?.uid;

    if (!uid) {
      Swal.fire('Error', 'You must be logged in first.', 'error');
      return;
    }

    const name = nameInput?.value?.trim() || '';
    const reason = reasonInput?.value?.trim() || '';

    if (!reason) {
      Swal.fire('Required', 'Please enter your reason or business information.', 'warning');
      return;
    }

    // 🟢 Confirm before submitting
    const confirm = await Swal.fire({
      title: 'Submit Application?',
      text: 'You are applying for the Wholesaler role (Buy & Sell access).',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Yes, Submit',
      cancelButtonText: 'Cancel'
    });

    if (!confirm.isConfirmed) return;

    const appRef = database.ref('applications/' + uid);

    try {
      const snap = await appRef.once('value');

      if (snap.exists()) {
        const app = snap.val();

        if (app.status === 'pending') {
          Swal.fire('Already Submitted', 'You already have a pending application.', 'info');
          return;
        }

        if (app.status === 'approved') {
          Swal.fire('Already Approved', 'You are already a wholesaler.', 'success');
          return;
        }

        if (app.status === 'declined') {
          // Reapply logic
          submitApplication(uid, name, reason, appRef, true);
          return;
        }
      }

      // New application
      submitApplication(uid, name, reason, appRef, false);
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  });
}


// ✅ Helper for writing to Firebase
function submitApplication(uid, name, reason, appRef, isReapply = false) {
  const appData = {
    uid,
    name,
    reason,
    status: 'pending',
    submittedAt: Date.now(),
    ...(isReapply ? { reapply: true } : {})
  };

  appRef.set(appData)
    .then(() => {
      Swal.fire(
        isReapply ? 'Reapplied!' : 'Application Sent!',
        isReapply
          ? 'Your reapplication has been sent for review.'
          : 'Your wholesaler application was successfully submitted.',
        'success'
      );
      document.getElementById('applyReason').value = '';
      loadInbox?.();
    })
    .catch(err => Swal.fire('Error', err.message, 'error'));
}


function showPage(page) {
  // Hide only main app pages
  const allMainPages = document.querySelectorAll('#mainApp > .app-block, #mainApp > .app-page');
  allMainPages.forEach(el => el.classList.add('hidden'));

  // Show target
  const target = document.getElementById(page);
  if (target) target.classList.remove('hidden');

  // Highlight active nav
  document.querySelectorAll('.bottom-nav .nav-btn').forEach(b => b.classList.remove('active'));
  const activeBtn = document.querySelector(`.bottom-nav .nav-btn[data-page="${page}"]`);
  if (activeBtn) activeBtn.classList.add('active');
}



// ===== Home tabs =====
function attachHomeTabHandlers(){
  const homeBtns = $$('.home-tab-btn');
  homeBtns.forEach(b=>{
    b.onclick = ()=> {
      homeBtns.forEach(x=>x.classList.remove('active'));
      b.classList.add('active');
      const tab = b.dataset.tab;
      $$('#homeContent .home-section').forEach(s => s.classList.add('hidden'));
      const target = document.getElementById(tab);
      if(target) target.classList.remove('hidden');
    };
  });
}

// ===== Cart tab behavior =====
function attachCartTabHandlers(){
  const cartTabs = document.querySelectorAll('.cart-tabs-visual .tab-card.user-card');
  const cartContents = document.querySelectorAll('#cartContent .tab-content');

  cartTabs.forEach(tab=>{
    tab.addEventListener('click', () => {
      // Remove active from all tabs
      cartTabs.forEach(t => t.classList.remove('active'));
      // Activate clicked tab
      tab.classList.add('active');

      const targetId = tab.getAttribute('data-tab');
      // Show the corresponding content
      cartContents.forEach(content => {
        if(content.id === targetId) content.classList.add('active');
        else content.classList.remove('active');
      });
    });
  });
}


// 📌 FIXED & SAFE Admin Tabs (does not affect auto-login)
function attachAdminTabHandlers() {
  const adminTabs = document.querySelectorAll('#adminAccountTabs .tab-card');
  const adminContents = document.querySelectorAll('#adminContent .tab-content');

  // 🧩 Guard: ensure admin UI exists (avoid breaking non-admin sessions)
  if (!adminTabs.length || !adminContents.length) return;

  adminTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      // 🔹 Reset all tabs and contents
      adminTabs.forEach(t => t.classList.remove('active'));
      adminContents.forEach(c => c.classList.remove('active', 'hidden'));

      // 🔹 Activate clicked tab
      tab.classList.add('active');
      const targetId = tab.getAttribute('data-tab');
      const target = document.getElementById(targetId);
      if (target) {
        target.classList.add('active');
      }

      // 🔹 Load data for each specific tab safely
      try {
        switch (targetId) {
          case 'reportsTab':
            if (typeof loadReports === 'function') loadReports();
            break;
          case 'applicationsTab':
            if (typeof loadApplications === 'function') loadApplications();
            break;
          case 'onProcessTab':
            if (typeof loadOnProcess === 'function') loadOnProcess();
            break;
          case 'transactionsTab':
            if (typeof loadAdminHistory === 'function') loadAdminHistory();
            break;
        }
      } catch (err) {
        console.warn(`⚠️ Tab load error in ${targetId}:`, err);
      }
    });
  });

  // ✅ Auto-activate first tab only if admin is logged in
  // This prevents interference with auto-login or other roles
  firebase.auth().onAuthStateChanged(user => {
    if (user && window.currentUserRole === 'admin') {
      const firstTab = adminTabs[0];
      if (firstTab) firstTab.click();
    }
  });
}



// ===== Cart visual handlers =====
function attachCartVisualHandlers(){
  const cards = Array.from(document.querySelectorAll('#cartTabVisual .tab-card, #adminTabVisual .tab-card'));
  cards.forEach(c => {
    c.onclick = () => {
      cards.forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      const tab = c.dataset.tab;
      $$('#cartContent .tab-content').forEach(sec => sec.classList.remove('active'));
      const target = document.getElementById(tab);
      if(target) target.classList.add('active');
      if(tab === 'ordersTab' || tab === 'deliveriesTab' || tab === 'historyTab') {
        loadCart(auth.currentUser?.uid);
      }
      if(tab === 'onProcessTab' || tab === 'adminHistoryTab') {
        loadAdminTabs();
      }
    };
  });
}

// ===== User CART =====
function loadCart(uid){
  loadOrders(uid);
  loadDeliveries(uid);
  loadHistory(uid);
}

// ================= ORDERS =================
function loadOrders(uid) {
  ordersList.innerHTML = '';
  if (!uid) { 
    updateCartCounts(); 
    return; 
  }

  const ref = database.ref('orders/' + uid);
  if (listeners['orders_' + uid]) listeners['orders_' + uid].off();
  listeners['orders_' + uid] = ref;

  // 🧠 Cache to store buyer credit scores
  const creditCache = {};

  ref.on('value', async snap => {
    ordersList.innerHTML = '';
    if (!snap.exists()) {
      ordersList.innerHTML = `<div class="empty-state">You don’t have any orders yet.</div>`;
      return;
    }

    const items = [];
    snap.forEach(child => items.push({ id: child.key, ...child.val() }));

    for (const o of items) {
      const id = o.id;
      const transactionId = o.transactionId || id;

      // 🟢 Auto-move to Deliveries when status = ItemOutForDelivery
      if (o.status === 'ItemOutForDelivery') {
        const deliveryRef = database.ref(`deliveries/${uid}/${id}`);
        const orderRef = database.ref(`orders/${uid}/${id}`);

        deliveryRef.once('value', async snap => {
          if (!snap.exists()) {
            const deliveryData = {
              ...o,
              movedToDeliveryAt: Date.now(),
              viewType: currentUserRole || 'user',
            };
            try {
              await deliveryRef.set(deliveryData);
              await orderRef.remove();
              pushToast(uid, `🚚 ${o.product || 'Item'} moved to Deliveries.`);
              pushTimeline(uid, id, `Item "${o.product || 'item'}" is now out for delivery.`);
            } catch (err) {
              console.warn('Auto-move to deliveries failed:', err);
            }
          }
        });
        continue; // Skip showing this order since it’s being moved
      }

      // =====================================
      // ⭐ Fetch Buyer Credit Score
      // =====================================
      let buyerCredit = creditCache[o.buyerId];
      if (buyerCredit === undefined && o.buyerId) {
        try {
          const snapUser = await database.ref(`users/${o.buyerId}/creditScore`).once('value');
          buyerCredit = snapUser.exists() ? Number(snapUser.val()) : 100;
          if (isNaN(buyerCredit)) buyerCredit = 100;
          creditCache[o.buyerId] = buyerCredit;
        } catch (err) {
          console.warn('⚠️ Credit score fetch failed:', err);
          buyerCredit = 100;
        }
      }
      if (buyerCredit === undefined || buyerCredit === null) buyerCredit = 100;

      // 🎨 Color coding
      let creditColor = 'grey';
      if (buyerCredit >= 80) creditColor = 'green';
      else if (buyerCredit >= 50) creditColor = 'yellow';
      else creditColor = 'red';

      // === NORMAL ORDERS RENDERING ===
      const div = document.createElement('div');
      div.className = 'orders-card unique-order-card';

      div.innerHTML = `
        <p><strong>Transaction ID:</strong> ${o.transactionId || id}</p>
        <h4 style="font-weight:bold; text-transform:uppercase;">${o.product || 'Item'}</h4>
        <p><strong>Qty:</strong> ${o.qty || ''} KG</p>
        ${o.price ? `<p><strong>Price per KG:</strong> ₱${o.price}</p>` : ''}
        ${o.price && o.qty ? `<h4>Total Price: ₱${Number(o.price) * Number(o.qty)}</h4>` : ''}
        ${o.deliveryPayment ? `<p><strong>Delivery Fee:</strong> ₱${o.deliveryPayment}</p>` : ''}
        ${o.destination ? `<p><strong>Destination:</strong> ${o.destination}</p>` : ''}
        ${o.ownerAddress ? `<p><strong>From:</strong> ${o.ownerAddress}</p>` : ''}
        <p><strong>Payment Method:</strong> ${o.paymentMethod || 'Cash on Delivery'}</p>
        ${(o.price && o.qty && o.deliveryPayment)
          ? `<h2>Total Payment: ₱${(Number(o.price) * Number(o.qty)) + Number(o.deliveryPayment)} (+delivery fee)</h2>`
          : ''}
        ${o.buyerName ? `<p><strong>Buyer:</strong> ${o.buyerName}</p>` : ''}
        ${o.buyerId ? `<p class="credit-score ${creditColor}">⭐ Buyer Credit Score: ${buyerCredit}</p>` : ''}
        <p class="status ${o.status}">
          ${statusIcons[o.status] || '⏳'} ${o.status}
        </p>
        <div class="card-actions"></div>
      `;

      const actions = div.querySelector('.card-actions');

      // =========================
      // 👑 OWNER (Seller) Controls
      // =========================
      const pendingStatuses = [
        'PendingApproval',
        'PendingSellerApproval',
        'PendingOrderApproval',
        'Pending',
        undefined,
        null,
        ''
      ];

      if (o.ownerId === auth.currentUser?.uid && pendingStatuses.includes(o.status)) {
        // ✅ APPROVE button
        const approveBtn = document.createElement('button');
        approveBtn.className = 'round-btn approve';
        approveBtn.title = 'Approve Order';
        approveBtn.innerHTML = '<i class="fas fa-check"></i>';
        approveBtn.onclick = async () => {
          try {
            const res = await Swal.fire({
              title: 'Approve this order for delivery?',
              text: 'This will make it available for drivers to claim.',
              icon: 'question',
              showCancelButton: true,
              confirmButtonText: 'Approve'
            });
            if (!res.isConfirmed) return;

            await sellerApproveOrder(transactionId, o);
            div.remove();
          } catch (err) {
            console.error('Approve error:', err);
            Swal.fire('Error', err.message || 'Something went wrong while approving.', 'error');
          }
        };

        // ❌ DECLINE button
        const declineBtn = document.createElement('button');
        declineBtn.className = 'round-btn decline';
        declineBtn.title = 'Decline Order';
        declineBtn.innerHTML = '<i class="fas fa-times"></i>';
        declineBtn.onclick = async () => {
          const { value: reason } = await Swal.fire({
            title: 'Reason for Decline',
            input: 'text',
            inputPlaceholder: 'Enter reason...',
            showCancelButton: true
          });
          if (!reason) return;

          const declined = {
            ...o,
            status: 'Declined',
            declineReason: reason,
            declinedAt: Date.now(),
          };

          const updates = {};
          updates[`history/${o.ownerId}/${transactionId}`] = declined;
          updates[`history/${o.buyerId}/${transactionId}`] = declined;
          updates[`orders/${o.ownerId}/${transactionId}`] = null;
          updates[`orders/${o.buyerId}/${transactionId}`] = null;

          await database.ref().update(updates);

          pushToast(o.buyerId, `🚫 Your order for ${o.product} was declined: ${reason}`);
          pushTimeline(o.buyerId, transactionId, `Order for ${o.product} declined. Reason: ${reason}`);

          div.remove();
          Swal.fire('Declined', 'Order moved to history.', 'info');
        };

        actions.appendChild(approveBtn);
        actions.appendChild(declineBtn);
      }

      // =========================
      // 👤 BUYER View (with Cancel button)
      // =========================
      if (o.buyerId === auth.currentUser?.uid) {
        if (['Pending', 'PendingApproval', 'PendingSellerApproval', 'OnProcess', 'Preparing'].includes(o.status)) {
          const cancelBtn = document.createElement('button');
          cancelBtn.className = 'round-btn admin-fail';
          cancelBtn.innerHTML = '<i class="fas fa-ban"></i> Cancel';
          cancelBtn.onclick = () => cancelBuyerOrder(o.buyerId, id, o);
          actions.appendChild(cancelBtn);
        } else {
          actions.innerHTML = `<p style="font-size:12px; color:#888;">Waiting for seller action...</p>`;
        }
      }

      ordersList.appendChild(div);
    }

    updateCartCounts();
  });
}


// =========================================================
// ❌ CANCEL ORDER (Buyer)
// ✅ Moves to History + Restores Seller Stock + Deducts Credit Score
// =========================================================
async function cancelBuyerOrder(buyerId, orderId, orderData) {
  try {
    const confirm = await Swal.fire({
      title: 'Cancel Order?',
      text: 'Do you want to cancel this order? This will return the item stock to the seller and deduct 2 credit score points.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Yes, cancel it',
      cancelButtonText: 'No',
    });

    if (!confirm.isConfirmed) return;

    const sellerId = orderData.ownerId;
    const productId = orderData.productId;
    const qty = Number(orderData.qty) || 0;
    const productName = orderData.product || "item";

    const time = Date.now();

    // 🧱 Build canceled order object
    const canceled = {
      ...orderData,
      status: "Canceled",
      canceledAt: time,
      canceledBy: buyerId,
    };

    const updates = {};

    // ✅ Move to history for both buyer and seller
    updates[`history/${buyerId}/${orderId}`] = canceled;
    if (sellerId) updates[`history/${sellerId}/${orderId}`] = canceled;

    // 🧹 Remove from active orders
    updates[`orders/${buyerId}/${orderId}`] = null;
    if (sellerId) updates[`orders/${sellerId}/${orderId}`] = null;

    // ✅ Restore stock to seller’s product list
    if (sellerId && productId && qty > 0) {
      const stockRef = database.ref(`products/${sellerId}/${productId}/stock`);
      const snap = await stockRef.once("value");
      const currentStock = Number(snap.val() || 0);
      await stockRef.set(currentStock + qty);
    }

    // ✅ Apply updates atomically
    await database.ref().update(updates);

    // 🟠 Deduct 2 credit score points from the buyer
    const creditRef = database.ref(`users/${buyerId}/creditScore`);
    const snapCredit = await creditRef.once("value");
    let currentScore = Number(snapCredit.val() || 100);
    let newScore = Math.max(0, currentScore - 2); // minimum 0

    await creditRef.set(newScore);
    console.log(`💳 Buyer ${buyerId} credit score updated: ${currentScore} → ${newScore}`);

    // ✅ Notify + timeline updates
    pushTimeline(buyerId, orderId, `❌ You canceled your order for "${productName}". Credit score -2 (now ${newScore}).`);
    if (sellerId)
      pushTimeline(sellerId, orderId, `❌ Buyer canceled the order for "${productName}".`);

    pushToast(buyerId, `❌ Order canceled. Credit score -2 (now ${newScore}).`);
    if (sellerId)
      pushToast(sellerId, `⚠️ Buyer canceled "${productName}". Stock returned.`);

    Swal.fire(
      "Canceled",
      `Your order has been canceled, stock restored to seller, and your credit score decreased by 2 points (now ${newScore}).`,
      "success"
    );

    // 🔁 Reload orders + history tabs
    if (typeof loadOrders === "function") loadOrders(buyerId);
    if (typeof loadHistory === "function") loadHistory();

  } catch (err) {
    console.error("Cancel order error:", err);
    Swal.fire("Error", err.message || "Failed to cancel order.", "error");
  }
}


// =========================================================
// 🧩 Shared Helper: Delivery Status Rules
// =========================================================
function getDeliveryStatusRules() {
  return {
    remove: ['Completed', 'FailedDelivery', 'deliverysuccess', 'deliveryfailed'],
    ignore: [
      'Pending', 'Processing', 'ForApproval', 'AwaitingDriver',
      'ForPickup', 'Preparing', 'Queued', 'Accepted'
    ],
    active: ['ItemOutForDelivery', 'OnDelivery', 'DeliveredPendingAdmin']
  };
}

// =========================================================
// 🚚 UNIVERSAL DELIVERIES TAB (Driver / Buyer / Seller)
// ✅ Buyers/Sellers: item info + driver info + payment details
// ✅ Drivers: full contact info
// ✅ Auto-cleans completed/failed entries
// ✅ Consistent with badge count logic
// ✅ Ignores pre-delivery (Pending/Processing) states
// =========================================================
async function loadDeliveries() {
  const deliveriesList = document.getElementById('deliveriesList');
  if (!deliveriesList || !auth.currentUser) return;

  const uid = auth.currentUser.uid;
  const { remove, ignore, active } = getDeliveryStatusRules();

  // 🔍 Get user role
  let currentUserRole = 'buyer';
  try {
    const userSnap = await database.ref('users/' + uid).once('value');
    currentUserRole = (userSnap.val()?.role || '').toLowerCase();
  } catch (err) {
    console.warn('⚠️ Failed to get user role:', err);
  }

  const ref = database.ref(`deliveries/${uid}`);
  if (listeners[`deliveries_${uid}`]) {
    try { listeners[`deliveries_${uid}`].off(); } catch {}
  }
  listeners[`deliveries_${uid}`] = ref;

  deliveriesList.innerHTML = `<div class="delivery-tab-loading">Loading your deliveries...</div>`;

  ref.on('value', async (snap) => {
    deliveriesList.innerHTML = '';

    const cleanup = {};
    let count = 0;

    if (!snap.exists()) {
      deliveriesList.innerHTML = `<div class="delivery-tab-empty">No deliveries assigned yet.</div>`;
      await cleanupEmptyDeliveries(uid);
      animateBadgeToZero();
      return;
    }

    const data = snap.val();
    const keys = Object.keys(data).reverse();

    for (const id of keys) {
      const d = data[id];
      if (!d) continue;

      const status = (d.status || '').trim();

      // 🧹 Cleanup completed/failed
      if (remove.includes(status)) {
        cleanup[`deliveries/${uid}/${id}`] = null;
        continue;
      }

      // 🚫 Skip anything not truly in delivery phase
      if (ignore.includes(status) || !active.includes(status)) continue;

      count++;

      const price = Number(d.price) || 0;
      const qty = Number(d.qty) || 0;
      const itemCost = price * qty;
      const deliveryPayment = Number(d.deliveryPayment) || 0;
      const deliveryFee = Number(d.deliveryFee) || 0;
      const total = itemCost + deliveryPayment + deliveryFee;

      const div = document.createElement('div');
      div.className = 'delivery-tab-card';

      let html = `
        <div class="delivery-tab-section item-info">
          <h3><strong>Transaction ID:</strong> ${d.transactionId || id}</h3>
          <h3>${d.product || 'Item'}</h3>
          <p>Qty: ${qty} KG @ ₱${price.toLocaleString()} per KG</p>
          <h3><strong>Status:</strong> ${status}</h3>
        </div>
      `;

      // 👤 Buyer / Seller / Customer / Farmer
      if (['buyer','seller','wholesaler','customer','farmer','customer/farmer'].includes(currentUserRole)) {
        html += `
          <div class="delivery-tab-section driver-info">
            <h4>🚚 Driver Information</h4>
            <p><strong>Name:</strong> ${d.driverName || 'Not Assigned'}</p>
            <p><strong>Phone:</strong> ${d.driverPhone || 'N/A'}</p>
          </div>
          <div class="delivery-tab-section payment-info">
            <h4>💰 Payment Details</h4>
            <p>Item Cost (₱${price.toLocaleString()} × ${qty}KG): <strong>₱${itemCost.toLocaleString()}</strong></p>
            <p>Rider Payment: ₱${deliveryPayment.toLocaleString()}</p>
            <p><strong>Total Payment:</strong> ₱${total.toLocaleString()}</p>
          </div>
        `;
      }

      // 🚛 Driver
      else if (['driver','driverin','driverout'].includes(currentUserRole)) {
        html += `
          <div class="delivery-tab-section seller-info">
            <h4>🏪 From (Seller)</h4>
            <p><strong>Name:</strong> ${d.ownerName || 'N/A'}</p>
            <p><strong>Phone:</strong> ${d.ownerPhone || 'N/A'}</p>
            <p><strong>Address:</strong> ${d.ownerAddress || 'N/A'}</p>
          </div>
          <div class="delivery-tab-section buyer-info">
            <h4>👤 To (Buyer)</h4>
            <p><strong>Name:</strong> ${d.buyerName || 'N/A'}</p>
            <p><strong>Phone:</strong> ${d.buyerPhone || 'N/A'}</p>
            <p><strong>Address:</strong> ${d.buyerAddress || d.destination || 'N/A'}</p>
          </div>
          <div class="delivery-tab-section payment-info">
            <h4>💰 Payment Details</h4>
            <p>Item Cost (₱${price.toLocaleString()} × ${qty}KG): <strong>₱${itemCost.toLocaleString()}</strong></p>
            <p>Rider Payment: ₱${deliveryPayment.toLocaleString()}</p>
            <p><strong>Total Payment:</strong> ₱${total.toLocaleString()}</p>
          </div>
        `;
      }

      html += `
        <div class="delivery-tab-actions">
          <button class="round-btn timeline-btn" title="View Timeline">
            <i class="fas fa-stream"></i>
          </button>
        </div>
      `;
      div.innerHTML = html;

      const tlBtn = div.querySelector('.timeline-btn');
      if (tlBtn) tlBtn.onclick = () => showTimelineModal(d);

      const actions = document.createElement('div');
      actions.className = 'delivery-tab-buttons';
      if (
        ['driver','driverin','driverout'].includes(currentUserRole) &&
        ['ItemOutForDelivery','OnDelivery'].includes(status)
      ) {
        const successBtn = document.createElement('button');
        successBtn.className = 'delivery-btn success';
        successBtn.textContent = 'Success';
        successBtn.onclick = () => finalizeDelivery(id, d, 'Delivered', successBtn);

        const failBtn = document.createElement('button');
        failBtn.className = 'delivery-btn fail';
        failBtn.textContent = 'Failed';
        failBtn.onclick = () => finalizeDelivery(id, d, 'Failed', failBtn);

        actions.appendChild(successBtn);
        actions.appendChild(failBtn);
      } else if (status === 'DeliveredPendingAdmin') {
        const pendingBtn = document.createElement('button');
        pendingBtn.className = 'delivery-btn pending';
        pendingBtn.textContent = '⏳ Pending Admin';
        pendingBtn.disabled = true;
        actions.appendChild(pendingBtn);
      }

      div.appendChild(actions);
      deliveriesList.appendChild(div);
    }

    if (Object.keys(cleanup).length > 0) {
      await database.ref().update(cleanup);
      await cleanupEmptyDeliveries(uid);
    }

    if (count === 0) {
      deliveriesList.innerHTML = `<div class="delivery-tab-empty">No active deliveries right now.</div>`;
      await cleanupEmptyDeliveries(uid);
      animateBadgeToZero();
    } else {
      updateDeliveriesBadge(count);
    }
  });
}

// =========================================================
// 🔄 Deliveries Badge (uses same shared status rules)
// =========================================================
async function updateDeliveriesBadgeForUser(uid) {
  try {
    if (!uid) uid = auth.currentUser?.uid;
    if (!uid) return;

    await new Promise(res => setTimeout(res, 400));

    const { remove, ignore, active } = getDeliveryStatusRules();
    let count = 0;

    const deliveriesSnap = await database.ref(`deliveries/${uid}`).once('value');
    if (deliveriesSnap.exists()) {
      const val = deliveriesSnap.val();
      for (const [tid, item] of Object.entries(val)) {
        if (!item) continue;
        const status = (item.status || '').trim();
        if (remove.includes(status) || ignore.includes(status)) continue;
        if (active.includes(status)) count++;
      }
      if (Object.keys(val).length === 0 || count === 0) {
        await cleanupEmptyDeliveries(uid);
      }
    } else {
      await cleanupEmptyDeliveries(uid);
    }

    const badge = document.querySelector('.delivery-badge-unique');
    if (badge) {
      if (count > 0) {
        badge.textContent = count;
        badge.style.display = 'inline-flex';
        badge.style.opacity = '1';
      } else {
        animateBadgeToZero();
      }
    }

    console.log(`🚚 Deliveries badge updated: ${count} active`);
    return count;
  } catch (err) {
    console.warn('⚠️ Failed to update deliveries badge:', err);
  }
}

// =========================================================
// 🧠 Centralized Delivery Status Rules
// =========================================================
function getDeliveryStatusRules() {
  return {
    // ❌ Always remove these
    remove: ['Completed', 'FailedDelivery', 'deliverysuccess', 'deliveryfailed', 'Delivered'],

    // 🚫 Ignore these (pre-delivery, checkout, or awaiting driver)
    ignore: ['Pending', 'Processing', 'AwaitingDriver', 'AwaitingPayment', 'Checkout', 'Paid', 'Approved'],

    // ✅ True active delivery stages only
    active: ['ItemOutForDelivery', 'OnDelivery', 'DeliveredPendingAdmin']
  };
}

// =========================================================
// 🧹 Helper: Cleanup & Badge Animation
// =========================================================
async function cleanupEmptyDeliveries(uid) {
  try {
    const ref = database.ref(`deliveries/${uid}`);
    const snap = await ref.once('value');
    if (!snap.exists() || Object.keys(snap.val() || {}).length === 0) {
      await ref.remove();
      console.log(`🧹 Force removed empty delivery branch for ${uid}`);
    }
  } catch (err) {
    console.warn('⚠️ Cleanup failed:', err);
  }
}

/* 🎯 Update delivery badge safely (isolated class fix) */
function updateDeliveriesBadge(count = 0) {
  const badge = document.querySelector('.delivery-badge-unique');
  if (!badge) return;

  badge.style.transition = 'opacity 0.3s ease';
  badge.classList.add('delivery-badge-isolated'); // ensure isolation

  if (count > 0) {
    badge.textContent = count;
    badge.style.display = 'inline-flex';
    badge.style.opacity = '1';
  } else {
    animateBadgeToZero();
  }
}

/* 🎨 Smooth fade-out + full reset */
function animateBadgeToZero() {
  const badge = document.querySelector('.delivery-badge-unique');
  if (!badge) return;

  badge.style.transition = 'opacity 0.4s ease';
  badge.style.opacity = '0';

  setTimeout(() => {
    badge.textContent = '';
    badge.style.display = 'none';
    badge.style.opacity = '1';
    badge.classList.add('delivery-badge-hidden');
  }, 400);
}


// =========================================================
// 🕒 LOAD HISTORY (Buyer / Seller / Driver / Admin)
// ✅ Includes unique .history- styles (isolated from others)
// ✅ Shows "Stock Restored" only to seller/admin
// =========================================================
function loadHistory(uid) {
  historyList.innerHTML = '';
  if (!uid) { updateCartCounts(); return; }

  const ref = database.ref('history/' + uid);
  if (listeners['history_' + uid]) listeners['history_' + uid].off();
  listeners['history_' + uid] = ref;

  ref.on('value', async snap => {
    historyList.innerHTML = '';

    if (!snap.exists()) {
      historyList.innerHTML = `<div class="history-empty-state">No past transactions yet.</div>`;
      return;
    }

    // 🔍 Get user role (for conditional visibility)
    let userRole = 'buyer';
    try {
      const roleSnap = await database.ref('users/' + uid + '/role').once('value');
      if (roleSnap.exists()) userRole = (roleSnap.val() || '').toLowerCase();
    } catch (e) {
      console.warn('Failed to get user role:', e);
    }

    snap.forEach(child => {
      const h = child.val();
      const id = child.key;
      const div = document.createElement('div');
      div.className = 'history-card';

      const total =
        (Number(h.price) || 0) * (Number(h.qty) || 0) +
        (Number(h.deliveryPayment) || 0);

      // 🧾 Display info
      let html = `
        <p class="history-id"><strong>Transaction ID:</strong> ${h.transactionId || id}</p>
        <h4 class="history-product">${h.product || 'Item'}</h4>
        <p><strong>Qty:</strong> ${h.qty || ''}</p>
        ${h.price ? `<p><strong>Price per KG:</strong> ₱${Number(h.price).toLocaleString()}</p>` : ''}
        ${h.price && h.qty ? `<h4><strong>Total Price:</strong> ₱${(h.price * h.qty).toLocaleString()}</h4>` : ''}
        ${h.destination ? `<p><strong>Destination:</strong> ${h.destination}</p>` : ''}
        ${h.driverName ? `<p><strong>Driver:</strong> ${h.driverName}</p>` : ''}
        ${h.deliveryFee ? `<p><strong>Delivery Fee:</strong> ₱${Number(h.deliveryFee).toLocaleString()}</p>` : ''}
        ${h.deliveryPayment ? `<p><strong>Delivery Payment:</strong> ₱${Number(h.deliveryPayment).toLocaleString()}</p>` : ''}
        ${(h.price && h.qty && h.deliveryPayment)
          ? `<h2><strong>Total Payment:</strong> ₱${total.toLocaleString()} (+delivery fee)</h2>`
          : ''}
      `;

      // 🧠 Custom Status Logic
      let statusBlock = '';

      if (h.status === 'Canceled' && h.canceledBy && h.canceledBy !== uid) {
        statusBlock = `<p class="history-status history-canceled">❌ <strong>Canceled by Buyer</strong></p>`;
      } else if (h.status === 'Canceled' && h.canceledBy === uid) {
        statusBlock = `<p class="history-status history-canceled">❌ <strong>You canceled this order</strong></p>`;
      } else if (h.status === 'Declined') {
        statusBlock = `<p class="history-status history-declined">🚫 Declined ${h.declineReason ? `(${h.declineReason})` : ''}</p>`;
      } else if (h.status === 'FailedDelivery') {
        statusBlock = `
          <p class="history-status history-failed">❌ Delivery Failed</p>
          ${h.failReason ? `<p class="history-reason"><strong>Reason:</strong> ${h.failReason}</p>` : ''}
        `;
        if (['seller', 'admin', 'farmer', 'customer/farmer'].includes(userRole)) {
          statusBlock += `<p class="history-restored">🔁 Stock Restored to Seller</p>`;
        }
      } else if (h.status === 'DeliveredPendingAdmin') {
        statusBlock = `<p class="history-status history-pending">📦 Delivered (Pending Admin)</p>`;
      } else if (h.status === 'Completed') {
        statusBlock = `<p class="history-status history-completed">✅ Completed</p>`;
      } else {
        statusBlock = `<p class="history-status">${statusIcons[h.status] || ''} ${h.status || 'Unknown'}</p>`;
      }

      html += statusBlock;

      // 🧭 Action Buttons
      html += `
        <div class="history-actions">
          <button class="history-btn copy-id" data-id="${h.transactionId || id}" title="Copy Transaction ID">
            <i class="fas fa-copy"></i>
          </button>
          <button class="history-btn timeline-btn" data-id="${id}" title="View Timeline">
            <i class="fas fa-stream"></i>
          </button>
        </div>
      `;

      div.innerHTML = html;

      // Timeline button handler
      const tlBtn = div.querySelector('.timeline-btn');
      if (tlBtn) {
        tlBtn.onclick = e => {
          e.stopPropagation();
          const tid = h.transactionId || id;
          if (typeof showTimelineModal === 'function') showTimelineModal(h);
          else if (typeof openTimelineModal === 'function') openTimelineModal(tid);
          else Swal.fire('Notice', 'Timeline viewer not available right now.', 'info');
        };
      }

      historyList.appendChild(div);
    });

    // 📋 Copy ID handler
    historyList.querySelectorAll('.copy-id').forEach(btn => {
      btn.onclick = e => {
        const tid = e.currentTarget.getAttribute('data-id');
        navigator.clipboard.writeText(tid).then(() => {
          Swal.fire('Copied!', 'Transaction ID copied.', 'success');
        });
      };
    });

    updateCartCounts();
  });
}


// ================= TIMELINE MODAL (UPDATED WITH COMPLETED AT) =================
function showTimelineModal(record) {
  // Remove existing modal to avoid duplicates
  document.querySelectorAll('.timeline-modal').forEach(m => m.remove());

  // 🔹 Status color and icon maps
  const statusColors = {
    pending: "#f4b400",
    approved: "#007bff",
    forpickup: "#007bff",
    pickup: "#007bff",
    ondelivery: "#ff8c00",
    delivered: "#28a745",
    success: "#28a745",
    completed: "#28a745",
    canceled: "#dc3545",
    declined: "#6c757d",
    failed: "#b02a37",
    onprocess: "#17a2b8",
    pendingapproval: "#f4b400",
    itemoutfordelivery: "#ff8c00",
    deliverysuccess: "#28a745",
    deliveryfailed: "#b02a37",
  };

  const statusIcons = {
    pending: "⏳",
    approved: "✅",
    forpickup: "📦",
    pickup: "🚚",
    ondelivery: "🚚",
    delivered: "📬",
    success: "🏁",
    completed: "🏁",
    canceled: "❌",
    declined: "🚫",
    failed: "⚠️",
    onprocess: "⚙️",
    pendingapproval: "⏳",
    itemoutfordelivery: "🚛",
    deliverysuccess: "🎉",
    deliveryfailed: "💥",
  };

  // ✅ Collect timeline steps safely
  const steps = [];

  const addStep = (label, time) => {
    if (time) steps.push({ status: label, timestamp: time });
  };

  // Standard lifecycle events
  addStep("Created", record.createdAt);
  addStep("Approved", record.approvedAt);
  addStep("Picked Up", record.pickedUpAt);
  addStep("Out for Delivery", record.ondeliveryAt);
  addStep("Delivered", record.deliveredAt);
  addStep("Completed", record.finishedAt || record.completedAt);
  addStep("Canceled", record.canceledAt);
  addStep("Declined", record.declinedAt);
  addStep("Failed", record.failedAt);
  addStep("Finalized", record.finalizedAt);

  // Include any dynamic history array
  if (Array.isArray(record.statusHistory)) {
    record.statusHistory.forEach(s => {
      if (s?.status) steps.push(s);
    });
  }

  // Sort steps by time ascending
  steps.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  // Remove near-duplicate entries (within 30s)
  const uniqueSteps = [];
  steps.forEach(step => {
    const s = (step.status || "").toLowerCase();
    const t = step.timestamp || 0;
    const duplicate = uniqueSteps.some(prev =>
      (prev.status || "").toLowerCase() === s &&
      Math.abs((prev.timestamp || 0) - t) < 30000
    );
    if (!duplicate) uniqueSteps.push(step);
  });

  // ✅ Build the visual timeline
  let timelineHtml = "";
  if (uniqueSteps.length > 0) {
    uniqueSteps.forEach(step => {
      const s = (step.status || "").toLowerCase();
      const color = statusColors[s] || "#888";
      const icon = statusIcons[s] || "📍";
      const ts = step.timestamp
        ? new Date(step.timestamp).toLocaleString("en-PH", {
            hour12: true,
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "No timestamp";

      timelineHtml += `
        <div class="timeline-step" 
             style="border-left:4px solid ${color}; padding-left:10px; margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-size:16px;">${icon}</span>
            <strong style="color:${color}; text-transform:capitalize;">${step.status}</strong>
          </div>
          <small style="color:#666;">${ts}</small>
        </div>
      `;
    });
  } else {
    timelineHtml = `<p style="text-align:center; color:#999;">No timeline data available.</p>`;
  }

  // ✅ Completed At (Summary Header)
  let completedHeader = "";
  if (record.completedAt || record.finishedAt) {
    const completedTime = new Date(record.completedAt || record.finishedAt).toLocaleString("en-PH", {
      hour12: true,
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    completedHeader = `
      <div style="background:#e8f7e9; border-left:4px solid #3bb273; padding:10px 12px; border-radius:6px; margin-bottom:10px;">
        <strong>✅ Completed At:</strong> ${completedTime}
      </div>
    `;
  }

  // ✅ Create modal container
  const modal = document.createElement("div");
  modal.className = "modal show timeline-modal";
  modal.innerHTML = `
    <div class="modal-content" style="max-width:420px; pointer-events:auto;">
      <h3 style="margin-bottom:10px;">📜 Transaction Timeline</h3>
      <div class="modal-body" style="max-height:400px; overflow-y:auto; padding-right:6px;">
        ${completedHeader}
        ${timelineHtml}
      </div>
      <div class="modal-actions" style="text-align:right; margin-top:15px;">
        <button class="cta-button small close-modal">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // ✅ Modal close events
  const closeBtn = modal.querySelector(".close-modal");
  closeBtn.addEventListener("click", e => {
    e.stopPropagation();
    modal.remove();
  });

  modal.addEventListener("click", e => {
    if (e.target === modal) modal.remove();
  });
}

// ======================================================
// 🌿 UNIFIED STOCKS HANDLER — Buy + Sell Tabs (with New Unique Card Design)
// ======================================================
function loadStocksAndSellList(uid) {
  const buyList = document.getElementById('homeBuyList');
  const sellList = document.getElementById('homeSellList');
  const buyEmpty = document.getElementById('homeBuyEmpty');
  const sellEmpty = document.getElementById('homeSellEmpty');

  if (!buyList || !sellList) return;

  buyList.innerHTML = `<div class="loading">Loading products...</div>`;
  sellList.innerHTML = '';

  const ref = database.ref('stocks');
  if (listeners['stocks']) listeners['stocks'].off();
  listeners['stocks'] = ref;

  const creditCache = {};
  if (window.activeBuyIntervals)
    Object.values(window.activeBuyIntervals).forEach(clearInterval);
  window.activeBuyIntervals = {};

  ref.on('value', async snap => {
    buyList.innerHTML = '';
    sellList.innerHTML = '';
    let anyBuy = false;
    let anySell = false;
    const now = Date.now();
    const updates = {};

    if (!snap.exists()) {
      buyEmpty?.classList.remove('hidden');
      sellEmpty?.classList.remove('hidden');
      return;
    }

    buyEmpty?.classList.add('hidden');
    sellEmpty?.classList.add('hidden');

    const items = [];
    snap.forEach(child => items.push({ id: child.key, ...child.val() }));

    for (const p of items) {
      if (!p || p.status !== 'approved') continue;
      const id = p.id;
      const expiryTime = p.expiryAt || 0;

      // 🧹 Remove expired
      if (expiryTime && now >= expiryTime) {
        const expiredData = { ...p, status: 'expired', expiredAt: now };
        updates[`stocks/${id}`] = null;
        if (p.ownerId)
          updates[`history/${p.ownerId}/${id}`] = expiredData;
        continue;
      }

      // ⭐ Credit score
      let creditScore = creditCache[p.ownerId];
      if (creditScore === undefined && p.ownerId) {
        try {
          const snapUser = await database.ref(`users/${p.ownerId}/creditScore`).once('value');
          creditScore = snapUser.exists() ? Number(snapUser.val()) : 100;
          if (isNaN(creditScore)) creditScore = 100;
          creditCache[p.ownerId] = creditScore;
        } catch (err) {
          console.error('Credit fetch error:', err);
          creditScore = 100;
        }
      }
      if (creditScore === undefined || creditScore === null) creditScore = 100;

      let creditColor = 'grey';
      if (creditScore >= 80) creditColor = 'green';
      else if (creditScore >= 50) creditColor = 'yellow';
      else creditColor = 'red';

      // =====================================================
      // 🧱 Build Unique Product Card
      // =====================================================
      const div = document.createElement('div');
      div.className = 'unique-card';

      let timerLabel = expiryTime
        ? `<p class="stock-timer green" data-expiry="${expiryTime}">⏰ Calculating...</p>`
        : `<p class="stock-timer grey">♻️ No expiry (permanent)</p>`;

      div.innerHTML = `
        <div class="unique-card-header">
          <h3>${p.product || 'Unnamed Item'}</h3>
          <span class="unique-badge">₱${p.price || 0}/KG</span>
        </div>

        <div class="unique-card-body">
          <p><strong>Qty:</strong> ${p.qty || 0} KG</p>
          <p><strong>Seller:</strong> ${p.ownerName || 'Unknown Seller'}</p>
          <p><strong>Location:</strong> ${p.ownerAddress || 'Unknown Address'}</p>
          <p class="credit-score ${creditColor}">⭐ Credit Score: ${creditScore}</p>
          ${timerLabel}
        </div>

        <div class="unique-card-actions"></div>
      `;

      const actions = div.querySelector('.unique-card-actions');

      // 🔘 Buttons
      if (currentUserRole === 'admin') {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'unique-btn danger';
        removeBtn.textContent = 'Remove';
        removeBtn.onclick = () => {
          Swal.fire({
            title: `Remove stock?`,
            text: `Do you really want to remove ${p.product}?`,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Yes, remove',
          }).then(res => {
            if (res.isConfirmed) {
              database.ref('stocks/' + id).remove().then(() => {
                addActivity(`🗑️ Admin removed stock: ${p.product}`);
                Swal.fire('Removed!', '', 'success');
              });
            }
          });
        };
        actions.appendChild(removeBtn);
      }
      else if (uid && p.ownerId === uid) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'unique-btn warning';
        removeBtn.textContent = 'Remove';
        removeBtn.onclick = () => {
          Swal.fire({
            title: 'Remove your stock?',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Remove',
          }).then(res => {
            if (res.isConfirmed)
              database.ref('stocks/' + id).remove();
          });
        };
        actions.appendChild(removeBtn);
      }
      else {
        const buyBtn = document.createElement('button');
        buyBtn.className = 'unique-btn success';
        buyBtn.innerHTML =
          p.qty <= 0
            ? '<i class="fas fa-times"></i> Out of Stock'
            : '<i class="fas fa-shopping-cart"></i> Buy Now';
        buyBtn.disabled = p.qty <= 0;
        buyBtn.onclick = () => openCheckoutModal(p, id);
        actions.appendChild(buyBtn);

const reportBtn = document.createElement('button');
reportBtn.className = 'unique-btn outline';
reportBtn.innerHTML = '<i class="fas fa-flag"></i> Report';

reportBtn.onclick = async () => {
  const user = auth.currentUser;
  if (!user) {
    Swal.fire('Not Logged In', 'Please log in to report a seller.', 'warning');
    return;
  }

  // Ask for report reason
  const { value: reason } = await Swal.fire({
    title: 'Report Seller',
    input: 'textarea',
    inputLabel: 'Reason for report',
    inputPlaceholder: 'Enter reason...',
    showCancelButton: true,
    confirmButtonText: 'Submit',
  });

  if (!reason) return;

  // 🧾 Build full report object with item + user details
  const report = {
    reportedId: p.ownerId || null,
    reportedName: p.ownerName || 'Unknown Seller',
    reporter: user.uid,
    reporterName: user.displayName || 'Unknown User',
    product: p.product || 'Unknown Product',
    stockId: p.sid || p.id || null,
    qty: p.qty || 0,
    price: p.price || 0,
    ownerAddress: p.ownerAddress || '',
    reason: reason,
    status: 'pending',
    timestamp: Date.now()
  };

  // Save report in database
  try {
    await database.ref('reports').push(report);
    Swal.fire('Reported!', 'Your report has been submitted successfully.', 'success');
  } catch (err) {
    console.error('Report save error:', err);
    Swal.fire('Error', 'Failed to submit your report. Try again later.', 'error');
  }
};
actions.appendChild(reportBtn);


      }

      // ⏳ Countdown
      if (expiryTime && expiryTime > 0) {
        const timerEl = div.querySelector('.stock-timer');
        const updateTimer = () => {
          const remaining = expiryTime - Date.now();
          if (remaining <= 0) {
            clearInterval(window.activeBuyIntervals[id]);
            div.remove();
            const expiredNow = { ...p, status: 'expired', expiredAt: Date.now() };
            updates[`stocks/${id}`] = null;
            if (p.ownerId)
              updates[`history/${p.ownerId}/${id}`] = expiredNow;
            database.ref().update(updates);
            return;
          }
          const hrs = Math.floor(remaining / (1000 * 60 * 60));
          const mins = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60));
          timerEl.textContent = `⏰ ${hrs}h ${mins}m left`;
          timerEl.style.color = remaining < 2 * 3600000 ? '#e53935' : '#43a047';
        };
        updateTimer();
        window.activeBuyIntervals[id] = setInterval(updateTimer, 30000);
      }

      // Append
      if (uid && p.ownerId === uid) {
        sellList.appendChild(div);
        anySell = true;
      } else {
        buyList.appendChild(div);
        anyBuy = true;
      }
    }

    buyEmpty?.classList.toggle('hidden', anyBuy);
    sellEmpty?.classList.toggle('hidden', anySell);

    if (Object.keys(updates).length > 0)
      database.ref().update(updates);
  });
}


// ======================= BUY / CHECKOUT MODAL =======================

// Global variable to store selected product
let checkoutProduct = null;

function openCheckoutModal(st, sid) {
  checkoutProduct = { ...st, sid };

  if (checkoutProductInfo)
    checkoutProductInfo.textContent = `${st.product} — ₱${st.price} / kg`;

  if (checkoutQty) checkoutQty.value = 1;

  const userAddress = document.getElementById("profileAddressDisplay")?.innerText.trim();
  if (checkoutDestination) checkoutDestination.value = userAddress || "";

  if (checkoutMethod) checkoutMethod.value = "Cash on Delivery";

  if (checkoutModal) {
    checkoutModal.classList.remove("hidden");
    setTimeout(() => checkoutModal.classList.add("show"), 10);
  }

  if (bottomNav) bottomNav.classList.add("hidden");
  if (checkoutDestinationWrap) checkoutDestinationWrap.style.display = "";
}

// =====================================================
// ❌ Cancel Checkout — Close modal and reset
// =====================================================
if (cancelCheckoutBtn) {
  cancelCheckoutBtn.addEventListener("click", () => {
    if (checkoutModal) {
      checkoutModal.classList.remove("show");
      setTimeout(() => checkoutModal.classList.add("hidden"), 250);
    }
    if (bottomNav) bottomNav.classList.remove("hidden");
    checkoutProduct = null;
  });
}

// =====================================================
// ✅ Buyer: Confirm Checkout — with Credit Score + Auto Refresh + Quantity Buttons
// =====================================================
if (confirmCheckoutBtn) {
  confirmCheckoutBtn.addEventListener("click", async () => {
    try {
      const uid = auth.currentUser?.uid;
      if (!uid) {
        Swal.fire("Not Logged In", "Please login first.", "warning");
        return;
      }

      const qty = Number(checkoutQty?.value) || 1;
      const dest = checkoutDestination?.value.trim() || "";

      if (!checkoutProduct || !checkoutProduct.sid) {
        Swal.fire("Error", "No product selected.", "error");
        return;
      }

      const stockRef = database.ref(`stocks/${checkoutProduct.sid}`);
      const stockSnap = await stockRef.once("value");
      if (!stockSnap.exists()) {
        Swal.fire("Unavailable", "This item is no longer available.", "warning");
        return;
      }

      const stock = stockSnap.val();
      const currentStock = Number(stock.qty) || 0;

      if (currentStock <= 0) {
        Swal.fire("Out of Stock", "This item is out of stock.", "warning");
        await stockRef.remove();
        return;
      }

      if (qty > currentStock) {
        Swal.fire("Insufficient Stock", `Only ${currentStock} left in stock.`, "warning");
        return;
      }

      // 🔹 Fetch buyer & seller info
      const [buyerSnap, ownerSnap] = await Promise.all([
        database.ref("users/" + uid).once("value"),
        database.ref("users/" + stock.ownerId).once("value")
      ]);
      const buyer = buyerSnap.val() || {};
      const owner = ownerSnap.val() || {};

      // 🔹 Fetch buyer credit score (default 100)
      let buyerCreditScore = 100;
      try {
        const creditSnap = await database.ref(`users/${uid}/creditScore`).once("value");
        if (creditSnap.exists()) {
          buyerCreditScore = Number(creditSnap.val());
          if (isNaN(buyerCreditScore)) buyerCreditScore = 100;
        }
      } catch (err) {
        console.warn("⚠️ Could not fetch buyer credit score:", err);
        buyerCreditScore = 100;
      }

      // 🔹 Generate transaction ID
      const counterSnap = await database.ref("orderCounter").transaction(n => (n || 0) + 1);
      const counter = counterSnap.snapshot.val();
      const transactionId = `ORD${String(counter).padStart(3, "0")}`;

      // 🔹 Build order object (includes buyerCreditScore)
      const payload = {
        transactionId,
        stockId: checkoutProduct.sid,
        product: stock.product,
        price: Number(stock.price) || 0,
        qty,
        subtotal: (Number(stock.price) || 0) * qty,
        ownerId: stock.ownerId,
        ownerName: stock.ownerName || "",
        ownerAddress: stock.ownerAddress || "",
        buyerId: uid,
        buyerName: buyer.name || "",
        buyerAddress: buyer.address || "",
        buyerPhone: buyer.phone || "",
        destination: dest || buyer.address || "",
        type: "order",
        status: "PendingSellerApproval",
        paymentMethod: "Cash on Delivery",
        createdAt: Date.now(),
        buyerCreditScore
      };

      // 🔹 Deduct stock
      const remaining = currentStock - qty;
      if (remaining <= 0) {
        await stockRef.remove();
      } else {
        await stockRef.update({ qty: remaining });
      }

      // 🔹 Save order under both buyer & seller
      await Promise.all([
        database.ref(`orders/${payload.buyerId}/${transactionId}`).set(payload),
        database.ref(`orders/${payload.ownerId}/${transactionId}`).set(payload),
        database.ref(`pendingOrders/${transactionId}`).set(payload)
      ]);

      // ✅ CLEANUP & REFRESH
      Swal.fire("Order Submitted!", `Transaction ID: ${transactionId}`, "success");

      // Hide modal
      checkoutModal?.classList.remove("show");
      setTimeout(() => checkoutModal?.classList.add("hidden"), 250);
      if (bottomNav) bottomNav.classList.remove("hidden");
      checkoutProduct = null;

      // 🧹 Clear ghost nodes before reload
      [ordersList, deliveriesList, historyList].forEach(list => list && (list.innerHTML = ""));

      // 🔁 Reload for buyer immediately
      const reloadUID = auth.currentUser?.uid;
      if (typeof loadOrders === "function") loadOrders(reloadUID);
      if (typeof loadDeliveries === "function") loadDeliveries(reloadUID);
      if (typeof loadHistory === "function") loadHistory(reloadUID);

      // 🔔 Trigger real-time refresh for seller & driver apps
      database.ref("refreshTrigger").set(Date.now());

    } catch (err) {
      console.error("Checkout error:", err);
      Swal.fire("Error", err.message || "Something went wrong during checkout.", "error");
    }
  });
}

// =====================================================
// 🟢 Quantity Button Handlers (+ / −) for Checkout
// =====================================================
document.addEventListener("DOMContentLoaded", () => {
  const addBtn = document.getElementById("addQtyBtn");
  const minusBtn = document.getElementById("minusQtyBtn");
  const qtyInput = document.getElementById("checkoutQty");

  if (!addBtn || !minusBtn || !qtyInput) return;

  addBtn.addEventListener("click", async () => {
    let val = parseInt(qtyInput.value) || 1;
    const sid = checkoutProduct?.sid;
    if (!sid) return;
    const snap = await database.ref(`stocks/${sid}/qty`).once("value");
    const maxQty = Number(snap.val()) || 1;
    if (val < maxQty) qtyInput.value = val + 1;
    else Swal.fire("Limit Reached", `Only ${maxQty} left in stock.`, "info");
  });

  minusBtn.addEventListener("click", () => {
    let val = parseInt(qtyInput.value) || 1;
    if (val > 1) qtyInput.value = val - 1;
  });
});

// =====================================================
// 🔁 Global refresh listener (for all roles)
// =====================================================
database.ref("refreshTrigger").on("value", () => {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  [ordersList, deliveriesList, historyList].forEach(list => list && (list.innerHTML = ""));
  if (typeof loadOrders === "function") loadOrders(uid);
  if (typeof loadDeliveries === "function") loadDeliveries(uid);
  if (typeof loadHistory === "function") loadHistory(uid);
});

// =====================================================
// 🧱 Seller Approval / Decline Flow
// =====================================================
async function loadSellerOrders() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const list = document.getElementById("sellerOrdersList");
  if (!list) return;
  list.innerHTML = "";

  const ref = database.ref("orders/" + uid);
  if (listeners["sellerOrders"]) listeners["sellerOrders"].off();
  listeners["sellerOrders"] = ref;

  ref.on("value", (snap) => {
    list.innerHTML = "";
    if (!snap.exists()) {
      list.innerHTML = `<div class="empty-state">No current orders.</div>`;
      return;
    }

    snap.forEach((child) => {
      const o = child.val();
      const id = child.key;

      const div = document.createElement("div");
      div.className = "orders-card";
      div.innerHTML = `
        <div>
          <h4>${o.product}</h4>
          <p><strong>Qty:</strong> ${o.qty}</p>
          <p><strong>Buyer:</strong> ${o.buyerName || "Unknown"}</p>
          <p><strong>Phone:</strong> ${o.buyerPhone || "N/A"}</p>
          <p><strong>Address:</strong> ${o.buyerAddress || "N/A"}</p>
          <p><strong>Status:</strong> ${o.status}</p>
        </div>
      `;

      if (o.status === "PendingApproval") {
        const actions = document.createElement("div");
        actions.className = "card-actions";

        // ✅ APPROVE ORDER
        const approveBtn = document.createElement("button");
        approveBtn.className = "round-btn admin-approve";
        approveBtn.innerHTML = `<i class="fas fa-check"></i>`;
        approveBtn.title = "Approve Order";

        approveBtn.onclick = async () => {
          Swal.fire({
            title: "Approve this order?",
            text: "This will move the order to Pending Deliveries.",
            icon: "question",
            showCancelButton: true,
            confirmButtonText: "Approve",
          }).then(async (res) => {
            if (!res.isConfirmed) return;

            const deliveryData = {
              ...o,
              status: "WaitingForDriver",
              approvedAt: Date.now(),
              approvedByOwner: uid,
            };

            const updates = {};
            updates[`pendingDeliveries/${id}`] = deliveryData;
            updates[`orders/${uid}/${id}/status`] = "Approved";
            updates[`orders/${o.buyerId}/${id}/status`] = "Approved";
            updates[`pendingStock/${id}/status`] = "Approved";
            await database.ref().update(updates);

            // 🔔 Notifications + Timeline
            pushToast(o.buyerId, `Your order ${o.transactionId} was approved by the seller.`);
            pushToast("admin", `Seller approved order ${o.transactionId}.`);
            pushTimeline(o.buyerId, id, "Your order has been approved and will be delivered soon.");
            pushTimeline(uid, id, "You approved an order and it is now waiting for a driver.");
            pushTimeline("admin", id, "Seller approved order and moved it to deliveries.");
            notifyDrivers(`New delivery task available: ${o.product}`);

            Swal.fire("Approved", "Order moved to Pending Deliveries.", "success");
          });
        };

        // ❌ DECLINE ORDER
        const declineBtn = document.createElement("button");
        declineBtn.className = "round-btn admin-decline";
        declineBtn.innerHTML = `<i class="fas fa-times"></i>`;
        declineBtn.title = "Decline Order";

        declineBtn.onclick = () => {
          Swal.fire({
            title: "Reason for Decline",
            input: "text",
            inputPlaceholder: "Enter reason...",
            showCancelButton: true,
          }).then(async (res) => {
            if (!res.isConfirmed || !res.value) return;
            const reason = res.value;

            const declined = {
              ...o,
              status: "DeclinedBySeller",
              reason,
              declinedAt: Date.now(),
            };

            const updates = {};
            updates[`history/${uid}/${id}`] = declined;
            updates[`history/${o.buyerId}/${id}`] = declined;
            updates[`pendingStock/${id}`] = declined;
            updates[`orders/${uid}/${id}`] = null;
            updates[`orders/${o.buyerId}/${id}`] = null;
            await database.ref().update(updates);

            // 🔔 Notifications + Timeline
            pushToast(o.buyerId, `Your order ${o.transactionId} was declined. Reason: ${reason}`);
            pushToast("admin", `Seller declined order ${o.transactionId}.`);
            pushTimeline(o.buyerId, id, `Your order was declined. Reason: ${reason}`);
            pushTimeline(uid, id, `You declined an order. Reason: ${reason}`);
            pushTimeline("admin", id, `Seller declined order ${o.transactionId}.`);

            Swal.fire("Declined", "Order moved to History.", "info");
          });
        };

        actions.appendChild(approveBtn);
        actions.appendChild(declineBtn);
        div.appendChild(actions);
      }

      list.appendChild(div);
      if (p.qty <= 0) {
  database.ref('stocks/' + id).remove();
  return; // skip showing out-of-stock items
}

    });
  });
}

// =====================================================
// 🔔 Toast + Timeline Helpers
// =====================================================
function pushToast(userId, message) {
  if (!userId) return;
  database.ref("notifications/" + userId).push({
    message,
    createdAt: Date.now(),
  });
}

function pushTimeline(userId, transactionId, message) {
  if (!userId) return;
  database.ref("timeline/" + userId).push({
    transactionId,
    message,
    time: Date.now(),
  });
}

async function notifyDrivers(message) {
  const snap = await database.ref("users").orderByChild("role").equalTo("driver").once("value");
  snap.forEach((u) => pushToast(u.key, message));
}

// =====================================================
// 🧭 Real-Time Toast Listener for Logged-in User
// =====================================================
function listenForToasts() {
  const uid = auth.currentUser?.uid || "admin";
  const ref = database.ref("notifications/" + uid);
  if (listeners["toastNotifications"]) listeners["toastNotifications"].off();
  listeners["toastNotifications"] = ref;

  ref.on("child_added", (snap) => {
    const data = snap.val();
    if (!data) return;
    Toastify({
      text: data.message,
      duration: 5000,
      gravity: "top",
      position: "right",
      backgroundColor: "#333",
    }).showToast();

    database.ref("notifications/" + uid + "/" + snap.key).remove();
  });
}

// ================================
// Tab switching logic for admin
// ================================
document.addEventListener('DOMContentLoaded', ()=>{
  document.querySelectorAll('.tab-card').forEach(card=>{
    card.addEventListener('click', ()=>{
      const target = card.dataset.tab;

      // Hide all tabs
      document.querySelectorAll('.tab-content').forEach(c=> c.classList.remove('active'));
      document.getElementById(target).classList.add('active');

      // Show search only if Transactions tab
      if(target === 'adminHistoryTab'){
        document.getElementById('adminSearchWrap').style.display = 'block';
      } else {
        document.getElementById('adminSearchWrap').style.display = 'none';
      }
    });
  });
});

// ===== Sell action (Farmer submits stock for admin approval with expiry days) =====
if (sellBtn) sellBtn.addEventListener('click', async () => {
  const name = sellProduct.value.trim();
  const qty = Number(sellQty.value) || 0;
  const price = Number(sellPrice.value) || 0;
  const uid = auth.currentUser?.uid;
  const expiryDays = Number(document.getElementById('sellExpiryDays').value) || 0;

  if (!uid) {
    Swal.fire('Not logged in', 'Please login first', 'warning');
    return;
  }

  if (!name || qty <= 0 || price <= 0) {
    Swal.fire('Error', 'Please enter product, quantity, and price.', 'error');
    return;
  }

  if (expiryDays < 1 || expiryDays > 7) {
    Swal.fire('Invalid Expiry', 'Please select an expiry between 1 to 7 days.', 'warning');
    return;
  }

  try {
    const snap = await database.ref('users/' + uid).once('value');
    const u = snap.val() || {};

    const transactionId = await generateTransactionId('stock');
    const itemId = database.ref().push().key;

    const expiryDuration = expiryDays * 24; // store in hours for admin logic

    const obj = {
      id: itemId,
      product: name,
      qty,
      price,
      ownerId: uid,
      ownerName: u.name || u.email || 'Seller',
      ownerPhone: u.phone || '',
      ownerAddress: u.address || '',
      createdAt: Date.now(),
      status: 'PendingApproval',
      type: 'stock',
      transactionId,
      expiryDuration // 🟢 save farmer’s chosen expiry
    };

    await database.ref('pendingStock/' + itemId).set(obj);

    Swal.fire('Submitted', `Your item is waiting for admin approval (expires in ${expiryDays} day${expiryDays > 1 ? 's' : ''}).`, 'success');
    sellProduct.value = '';
    sellQty.value = '';
    sellPrice.value = '';
    document.getElementById('sellExpiryDays').value = '1';
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
});
// ===== Expiry day increment/decrement =====
const addExpiryBtn = document.getElementById('addExpiry');
const minusExpiryBtn = document.getElementById('minusExpiry');
const sellExpiryDays = document.getElementById('sellExpiryDays');

if (addExpiryBtn && minusExpiryBtn && sellExpiryDays) {
  addExpiryBtn.addEventListener('click', () => {
    let val = Number(sellExpiryDays.value);
    if (val < 7) sellExpiryDays.value = val + 1;
  });

  minusExpiryBtn.addEventListener('click', () => {
    let val = Number(sellExpiryDays.value);
    if (val > 1) sellExpiryDays.value = val - 1;
  });
}

// ===== Delivery request =====
if (deliverBtn) deliverBtn.addEventListener('click', ()=>{
  const product = deliverProduct.value.trim();
  const qty = Number(deliverQty.value) || 0;
  const destination = deliverDestination.value.trim();
  const receiverName = document.getElementById('deliverReceiverName')?.value.trim() || '';
  const receiverPhone = document.getElementById('deliverReceiverPhone')?.value.trim() || '';
  const receiverAddress = document.getElementById('deliverReceiverAddress')?.value.trim() || '';
  const uid = auth.currentUser?.uid;

  if(!product || !qty || !destination || !receiverName || !receiverPhone || !receiverAddress){
    Swal.fire('Missing Fields','Please complete all fields (including receiver info)','warning');
    return;
  }
  if(!uid){
    Swal.fire('Error','Not logged in','error');
    return;
  }

  database.ref('users/'+uid).once('value').then(userSnap=>{
    const buyer = userSnap.val() || {};

    // 🔹 Generate sequential DELIVERY transaction ID
    return database.ref('deliveryCounter').transaction(n => (n || 0) + 1).then(counterSnap=>{
      const counter = counterSnap.snapshot.val();
      const id = `DEL${String(counter).padStart(3,'0')}`;

      const payload = {
        product,
        qty,
        destination,
        userId: uid,
        type: 'delivery',
        status: 'pending',   // stays pending until admin approves
        createdAt: Date.now(),
        buyerName: buyer.name || '',
        buyerPhone: buyer.phone || '',
        buyerAddress: buyer.address || '',
        receiverName,
        receiverPhone,
        receiverAddress,
        transactionId: id
      };

      // ✅ Save request to admin’s "pendingDeliveries"
      return database.ref('pendingDeliveries/'+id).set(payload).then(()=>{
        // ✅ Also save under buyer’s Deliveries as "pending"
        return database.ref('deliveries/'+uid+'/'+id).set(payload);
      }).then(()=>{
        Swal.fire(
          'Delivery Request Submitted',
          `Your delivery is waiting for admin approval. Transaction ID: ${id}`,
          'success'
        );

        // clear inputs
        deliverProduct.value='';
        deliverQty.value='';
        deliverDestination.value='';
        if(document.getElementById('deliverReceiverName')) document.getElementById('deliverReceiverName').value='';
        if(document.getElementById('deliverReceiverPhone')) document.getElementById('deliverReceiverPhone').value='';
        if(document.getElementById('deliverReceiverAddress')) document.getElementById('deliverReceiverAddress').value='';
      });
    });
  }).catch(err=> Swal.fire('Error', err.message, 'error'));
});
// ===== BUY ACTION (Customer or Wholesaler) =====
if (buyBtn) buyBtn.addEventListener('click', () => {
  const product = buyProduct.value.trim();
  const qty = Number(buyQty.value) || 0;
  const uid = auth.currentUser?.uid;
  const ownerId = buyProduct.dataset.ownerId;  // Farmer ID
  const ownerName = buyProduct.dataset.ownerName || '';

  if (!product || !qty) {
    Swal.fire('Missing Fields', 'Please complete all fields.', 'warning');
    return;
  }
  if (!uid) {
    Swal.fire('Error', 'You must be logged in to buy.', 'error');
    return;
  }

  // 🔹 Get buyer info
  database.ref('users/' + uid).once('value').then(userSnap => {
    const buyer = userSnap.val() || {};

    // 🔹 Generate sequential ORDER transaction ID (ORD001, ORD002, ...)
    return database.ref('orderCounter').transaction(n => (n || 0) + 1).then(counterSnap => {
      const counter = counterSnap.snapshot.val();
      const orderId = `ORD${String(counter).padStart(3, '0')}`;
      const itemKey = database.ref().push().key; // Firebase unique key

      const order = {
        product,
        qty,
        buyerId: uid,
        buyerName: buyer.name || '',
        buyerPhone: buyer.phone || '',
        buyerAddress: buyer.address || '',
        ownerId,
        ownerName,
        transactionId: orderId,
        createdAt: Date.now(),
        status: 'PendingOrderApproval',
        type: 'order'
      };

      // ✅ Save order for admin approval
      return database.ref('orders/' + itemKey).set(order).then(() => {
        // ✅ Remove from approvedStock (Buy tab)
        return database.ref('approvedStock/' + itemKey).remove();
      }).then(() => {
        Swal.fire(
          'Order Submitted',
          `Your order has been sent for admin approval. Transaction ID: ${orderId}`,
          'success'
        );
        buyProduct.value = '';
        buyQty.value = '';
      });
    });
  }).catch(err => Swal.fire('Error', err.message, 'error'));
});

// ===== Admin Tabs =====
function loadAdminTabs() {
  loadPendingStocks();      // Farmer stock approvals
  loadPendingOrders();      // Customer/wholesaler order approvals
  loadPendingDeliveries();  // Admin approval for deliveries
  loadOnProcess();          // Active deliveries
  loadAdminHistory();       // Completed & declined history
  loadAdminActivity();      // Admin activity logs
  loadApplications();       // ✅ Wholesaler applications
}


// ================= PENDING STOCKS & ORDERS =================
function loadPendingStocks() {
  const pendingList = document.getElementById('pendingAdminList');
  if (!pendingList) return;
  pendingList.innerHTML = '';

  const ref = database.ref('pendingStock');
  if (listeners['pendingStock']) listeners['pendingStock'].off();
  listeners['pendingStock'] = ref;

  // 🧠 Cache to avoid redundant credit score lookups
  const creditCache = {};

  ref.on('value', async snap => {
    pendingList.innerHTML = '';
    let count = 0;

    if (!snap.exists()) {
      pendingList.innerHTML = `<div class="empty-state">No pending farmer stocks or orders.</div>`;
      return;
    }

    const items = [];
    snap.forEach(child => items.push({ id: child.key, ...child.val() }));

    for (const p of items) {
      const id = p.id;
      count++;

      // ⭐ Fetch seller (owner/farmer) credit score — fallback 100
      let sellerCredit = creditCache[p.ownerId];
      if (sellerCredit === undefined && p.ownerId) {
        try {
          const snapUser = await database.ref(`users/${p.ownerId}/creditScore`).once('value');
          sellerCredit = snapUser.exists() ? Number(snapUser.val()) : 100;
          if (isNaN(sellerCredit)) sellerCredit = 100;
          creditCache[p.ownerId] = sellerCredit;
        } catch (err) {
          console.warn('⚠️ Seller credit score fetch failed:', err);
          sellerCredit = 100;
        }
      }
      if (sellerCredit === undefined || sellerCredit === null) sellerCredit = 100;

      // ⭐ Buyer credit score — read from stored field or fetch if missing
      let buyerCredit = p.buyerCreditScore;
      if (buyerCredit === undefined && p.buyerId) {
        try {
          const snapBuyer = await database.ref(`users/${p.buyerId}/creditScore`).once('value');
          buyerCredit = snapBuyer.exists() ? Number(snapBuyer.val()) : 100;
        } catch (err) {
          console.warn('⚠️ Buyer credit score fetch failed:', err);
          buyerCredit = 100;
        }
      }

      // 🎨 Color code for seller + buyer
      const getColor = val => {
        if (val >= 80) return 'green';
        if (val >= 50) return 'yellow';
        return 'red';
      };
      const sellerColor = getColor(sellerCredit);
      const buyerColor = getColor(buyerCredit ?? 100);

      const div = document.createElement('div');
      div.className = 'orders-card unique-card'; // 🟢 unique card style

      const typeLabel = p.type === 'order' ? '🛒 Order Request' : '🌾 Farmer Stock';
      const statusText =
        p.type === 'order'
          ? 'Pending Seller Approval'
          : 'Pending Admin Approval';

      div.innerHTML = `
        <div class="order-details">
          <p><strong>Transaction ID:</strong> ${p.transactionId || id}</p>
          <h4>${p.product}</h4>
          <p>Qty: ${p.qty} ${p.price ? '| ₱' + p.price : ''}</p>
          ${p.destination ? `<p><strong>Destination:</strong> ${p.destination}</p>` : ''}
          <p><strong>Type:</strong> ${typeLabel}</p>
          ${p.ownerName ? `<p><strong>Seller:</strong> ${p.ownerName}</p>` : ''}
          <p class="credit-score ${sellerColor}">⭐ Seller Credit Score: ${sellerCredit}</p>
          ${p.buyerName ? `<p><strong>Buyer:</strong> ${p.buyerName}</p>` : ''}
          ${p.buyerId ? `<p class="credit-score ${buyerColor}">⭐ Buyer Credit Score: ${buyerCredit}</p>` : ''}
          <span class="status pending">⏳ ${statusText}</span>
        </div>
        <div class="card-actions">
          <button class="round-btn admin-approve" title="Approve"><i class="fas fa-check"></i></button>
          <button class="round-btn admin-decline" title="Decline"><i class="fas fa-times"></i></button>
        </div>
      `;

      // ✅ Approve Action
      div.querySelector('.admin-approve').addEventListener('click', async () => {
        if (p.type === 'order') {
          // 🟢 Order approval by owner (farmer)
          const confirm = await Swal.fire({
            title: 'Approve this order?',
            text: 'Approving will move it to Pending Deliveries for admin review.',
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Approve Order',
          });
          if (!confirm.isConfirmed) return;

          const delivery = {
            ...p,
            type: 'delivery',
            status: 'WaitingForAdminApproval',
            movedToDeliveryAt: Date.now(),
          };

          try {
            await database.ref('pendingDeliveries/' + id).set(delivery);
            await database.ref('pendingStock/' + id).remove();

            // Notify both buyer & seller
            if (p.buyerId)
              await database.ref('notifications/' + p.buyerId).push({
                title: 'Order Approved by Seller',
                message: `${p.product} is now awaiting admin delivery approval.`,
                timestamp: Date.now(),
              });

            Swal.fire('Approved', 'Order moved to Pending Deliveries.', 'success');
          } catch (err) {
            Swal.fire('Error', err.message, 'error');
          }
        } else {
          // 🟢 Farmer Stock approval (admin only)
          const confirm = await Swal.fire({
            title: 'Approve this farmer stock?',
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Approve Stock',
          });
          if (!confirm.isConfirmed) return;

          const now = Date.now();
          const durationMs = (p.expiryDuration || 0) * 60 * 60 * 1000;
          const expiryAt = durationMs > 0 ? now + durationMs : 0;

          const approved = {
            ...p,
            status: 'approved',
            approvedAt: now,
            expiryAt: expiryAt,
          };

          try {
            await database.ref('stocks/' + id).set(approved);
            await database.ref('pendingStock/' + id).remove();

            Swal.fire(
              '✅ Approved!',
              `${p.product} is now visible in the Buy tab${expiryAt ? ` until ${new Date(expiryAt).toLocaleString()}` : ' (no expiry)'}.`,
              'success'
            );
          } catch (err) {
            console.error('Approval error:', err);
            Swal.fire('Error', err.message || 'Failed to approve item.', 'error');
          }
        }
      });

      // ❌ Decline Action
      div.querySelector('.admin-decline').addEventListener('click', async () => {
        const { value: reason } = await Swal.fire({
          title: 'Reason for Decline',
          input: 'text',
          inputPlaceholder: 'Enter reason...',
          showCancelButton: true,
        });
        if (!reason) return;

        const declined = {
          ...p,
          status: 'Declined',
          reason,
          declinedAt: Date.now(),
        };

        const historyPath = p.type === 'order'
          ? 'adminHistory/'
          : 'farmerHistory/';

        try {
          await database.ref(historyPath + id).set(declined);
          await database.ref('pendingStock/' + id).remove();
          Swal.fire('Declined', 'Item moved to history.', 'info');
        } catch (err) {
          Swal.fire('Error', err.message, 'error');
        }
      });

      pendingList.appendChild(div);
    }

    if (adminPendingCountEl) adminPendingCountEl.textContent = count || 0;
    updateCartCounts();
  });
}



// ======================================================
// 🔻 DEDUCT STOCK AFTER BUYER CHECKOUT
// ======================================================
async function deductStock(ownerId, stockId, qtyPurchased) {
  try {
    const stockRef = database.ref(`stocks/${stockId}`);
    const snap = await stockRef.once('value');
    if (!snap.exists()) return;

    const stock = snap.val();
    const remaining = (Number(stock.qty) || 0) - Number(qtyPurchased);

    if (remaining <= 0) {
      // Out of stock → remove it
      await stockRef.remove();
      pushToast(ownerId, `❌ ${stock.product || 'Item'} is now out of stock.`);
    } else {
      await stockRef.update({ qty: remaining });
      console.log(`✅ Deducted ${qtyPurchased} from ${stock.product}, remaining: ${remaining}`);
    }
  } catch (err) {
    console.error("Stock deduction error:", err);
  }
}

// =========================================================
// 🕒 AUTO-CLEAN EXPIRED PRODUCTS (24-hour expiry)
// Called automatically when Buy tab loads
// =========================================================
async function cleanupExpiredProducts() {
  try {
    const productsRef = database.ref("products");
    const snapshot = await productsRef.once("value");
    if (!snapshot.exists()) return;

    const now = Date.now();
    const updates = {};

    snapshot.forEach(ownerSnap => {
      const ownerId = ownerSnap.key;
      ownerSnap.forEach(productSnap => {
        const product = productSnap.val();
        const pid = productSnap.key;
        const expiresAt = product.expiresAt || product.ExpiryAt || product.expiryAt;

        if (expiresAt && now > expiresAt) {
          updates[`products/${ownerId}/${pid}`] = null;
          console.log(`🧹 Removed expired product: ${product.product || pid}`);
        }
      });
    });

    if (Object.keys(updates).length > 0) {
      await database.ref().update(updates);
      console.log(`✅ Expired product cleanup complete (${Object.keys(updates).length} removed).`);
    }
  } catch (err) {
    console.error("Expired product cleanup failed:", err);
  }
}

// ================= PENDING ORDERS (CUSTOMER / WHOLESALER) =================
function loadPendingOrders() {
  const ordersList = document.getElementById('ordersList');
  if (!ordersList) return;

  const ref = database.ref('orders');
  if (listeners['orders']) listeners['orders'].off();
  listeners['orders'] = ref;

  ref.on('value', snap => {
    ordersList.innerHTML = '';
    let count = 0;

    if (!snap.exists()) {
      ordersList.innerHTML = `<div class="empty-state">No pending orders for approval.</div>`;
    } else {
      snap.forEach(child => {
        const p = child.val();
        const id = child.key;
        count++;

        const div = document.createElement('div');
        div.className = 'orders-card';
        div.innerHTML = `
          <div>
            <p><strong>Transaction ID:</strong> ${p.transactionId || id}</p>
            <h4 style="text-transform:uppercase; font-weight:700;">${p.product || 'Unknown Product'}</h4>
            <p><strong>Qty:</strong> ${p.qty || 0} KG | <strong>₱${p.price || 0}.00</strong></p>
            <p><strong>Buyer:</strong> ${p.buyerName || 'Unknown'}</p>
            <p><strong>Seller:</strong> ${p.ownerName || 'Unknown'}</p>
            <p><strong>Status:</strong> ⏳ Pending (waiting for admin approval)</p>
          </div>
          <div class="card-actions">
            <button class="round-btn admin-approve" title="Approve"><i class="fas fa-check"></i></button>
            <button class="round-btn admin-decline" title="Decline"><i class="fas fa-times"></i></button>
          </div>
        `;

        // ✅ APPROVE — move to pendingDeliveries with full address info
        div.querySelector('.admin-approve').addEventListener('click', () => {
          Swal.fire({
            title: 'Approve this order for delivery?',
            text: 'This will make it visible for drivers to claim.',
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Approve'
          }).then(res => {
            if (res.isConfirmed) {
              // 🟢 Fetch seller (owner) and buyer addresses before moving
              const ownerRef = database.ref('users/' + p.ownerId);
              const buyerRef = database.ref('users/' + p.buyerId);

              Promise.all([ownerRef.once('value'), buyerRef.once('value')])
                .then(([ownerSnap, buyerSnap]) => {
                  const owner = ownerSnap.val() || {};
                  const buyer = buyerSnap.val() || {};

                  const deliveryData = {
                    ...p,
                    type: 'delivery',
                    status: 'WaitingForDriver',
                    ownerAddress: owner.address || 'Unknown',
                    destination: buyer.address || 'Unknown',
                    ownerPhone: owner.phone || '',
                    buyerPhone: buyer.phone || '',
                    movedToDeliveryAt: Date.now()
                  };

                  // ✅ Move to pendingDeliveries
                  return database.ref('pendingDeliveries/' + id).set(deliveryData);
                })
                .then(() => database.ref('orders/' + id).remove())
                .then(() => {
                  Swal.fire('Approved', 'Order moved to Pending Deliveries.', 'success');
                })
                .catch(err => Swal.fire('Error', err.message, 'error'));
            }
          });
        });

        // ❌ DECLINE — move to adminHistory
        div.querySelector('.admin-decline').addEventListener('click', () => {
          Swal.fire({
            title: 'Reason for Decline',
            input: 'text',
            inputPlaceholder: 'Enter reason...',
            showCancelButton: true
          }).then(res => {
            if (res.isConfirmed && res.value) {
              const declined = {
                ...p,
                status: 'DeclinedByAdmin',
                reason: res.value,
                declinedAt: Date.now()
              };

              database.ref('adminHistory/' + id).set(declined);
              database.ref('orders/' + id).remove();
              Swal.fire('Declined', 'Order moved to Admin History.', 'info');
            }
          });
        });

        ordersList.appendChild(div);
      });
    }

    updateCartCounts();
  });
}
// ======================================================
// 🧾 ADMIN: LOAD PENDING DELIVERIES (NeedAdminApproval)
// ✅ Shows credit scores for Buyer, Seller & Driver
// ✅ Displays total price computation
// ✅ Atomic cleanup + sync to On-Process tab
// ======================================================
function loadPendingDeliveries() {
  const container = document.getElementById('pendingDeliveriesList');
  if (!container) return;

  container.innerHTML = `<div class="loading">Loading pending deliveries...</div>`;

  const ref = database.ref('pendingDeliveries');
  ref.off();

  // 🧠 Cache credit scores to minimize Firebase reads
  const creditCache = {};

  async function getCreditScore(uid) {
    if (!uid) return 100;
    if (creditCache[uid] !== undefined) return creditCache[uid];
    try {
      const snap = await database.ref(`users/${uid}/creditScore`).once('value');
      let score = snap.exists() ? Number(snap.val()) : 100;
      if (isNaN(score)) score = 100;
      creditCache[uid] = score;
      return score;
    } catch {
      return 100;
    }
  }

  function creditColor(score) {
    if (score >= 80) return 'green';
    if (score >= 50) return 'yellow';
    return 'red';
  }

  ref.on('value', async snap => {
    container.innerHTML = '';
    if (!snap.exists()) {
      container.innerHTML = `<div class="empty-state">No pending deliveries for approval.</div>`;
      return;
    }

    let found = false;

    const deliveries = [];
    snap.forEach(child => deliveries.push({ id: child.key, ...child.val() }));

    for (const d of deliveries) {
      if (d.status !== 'NeedAdminApproval') continue;
      found = true;
      const id = d.id;

      // 🧮 Fetch all credit scores
      const [buyerScore, sellerScore, driverScore] = await Promise.all([
        getCreditScore(d.buyerId),
        getCreditScore(d.ownerId),
        getCreditScore(d.driverId),
      ]);

      // 💰 Compute subtotal & total
      const basePrice = (Number(d.price) || 0) * (Number(d.qty) || 1);
      const deliveryFee = Number(d.deliveryFee) || 0;
      const deliveryPayment = Number(d.deliveryPayment) || 0;
      const totalPayment = basePrice + deliveryFee + deliveryPayment;

      const card = document.createElement('div');
      card.className = 'delivery-card light-card';
      card.innerHTML = `
        <div>
          <h4 style="text-transform:uppercase; font-weight:700;">${d.product || 'Delivery Item'}</h4>
          <p><strong>FROM:</strong> ${d.ownerAddress || 'Unknown'}<br>
          <strong>TO:</strong> ${d.destination || 'Unknown'}</p>
          <p><strong>Quantity:</strong> ${d.qty || 0} KG</p>
          <p><strong>Price per KG:</strong> ₱${Number(d.price || 0).toLocaleString()}</p>
          <p><strong>Total Payment (current):</strong> <span style="font-weight:600;">₱${totalPayment.toLocaleString()}</span></p>
          <hr>
          <p><strong>Seller:</strong> ${d.ownerName || 'Unknown Seller'}
             <span class="credit-score ${creditColor(sellerScore)}">⭐ ${sellerScore}</span></p>
          <p><strong>Buyer:</strong> ${d.buyerName || 'Unknown Buyer'}
             <span class="credit-score ${creditColor(buyerScore)}">⭐ ${buyerScore}</span></p>
          <p><strong>Driver:</strong> ${d.driverName || 'Not assigned'}
             <span class="credit-score ${creditColor(driverScore)}">⭐ ${driverScore}</span></p>
        </div>
        <div class="card-actions"></div>
      `;

      const actions = card.querySelector('.card-actions');

      // ✅ APPROVE BUTTON
      const approveBtn = document.createElement('button');
      approveBtn.className = 'round-btn admin-approve';
      approveBtn.innerHTML = `<i class="fas fa-check"></i>`;
      approveBtn.title = 'Approve & Input Amount';

      approveBtn.onclick = async () => {
        try {
          const { value: inputAmount } = await Swal.fire({
            title: 'Approve Delivery?',
            text: `Enter delivery payment for "${d.product || 'Unknown Item'}":`,
            input: 'number',
            inputPlaceholder: 'Enter delivery payment (₱)',
            showCancelButton: true,
            confirmButtonText: 'Confirm Approval'
          });

          if (inputAmount === undefined) return;

          const deliveryPayment = Number(inputAmount);
          if (isNaN(deliveryPayment) || deliveryPayment <= 0) {
            Swal.fire('Invalid Amount', 'Please enter a valid positive number.', 'warning');
            return;
          }

          const timeNow = Date.now();
          const newTotal = basePrice + deliveryFee + deliveryPayment;

          const approved = {
            ...d,
            status: 'ItemOutForDelivery',
            approvedAt: timeNow,
            deliveryPayment,
            totalPayment: newTotal,
            approvedBy: auth.currentUser?.uid || 'admin'
          };

          // ✅ Multi-path update
          const updates = {};
          updates[`onProcess/${id}`] = approved;
          updates[`pendingDeliveries/${id}`] = null;
          updates[`orders/${id}`] = null;

          if (d.buyerId)
            updates[`orders/${d.buyerId}/${id}`] = { ...approved, viewType: 'buyer' };
          if (d.ownerId)
            updates[`orders/${d.ownerId}/${id}`] = { ...approved, viewType: 'owner' };
          if (d.driverId) {
            updates[`orders/${d.driverId}/${id}`] = null;
            updates[`deliveries/${d.driverId}/${id}`] = { ...approved, viewType: 'driver' };
          }

          await database.ref().update(updates);

          // 🕓 Log Activity
          await database.ref('adminActivity').push({
            type: 'deliveryApproval',
            message: `✅ Approved ${d.product || 'item'} by ${d.driverName || 'driver'} (₱${deliveryPayment.toLocaleString()})`,
            timestamp: Date.now()
          });

          // 🔔 Notify
          const msg = `🚚 Admin approved delivery for ${d.product || 'item'} (₱${deliveryPayment.toLocaleString()} payment).`;
          if (typeof pushTimeline === 'function') {
            pushTimeline('admin', id, msg);
            if (d.buyerId) pushTimeline(d.buyerId, id, msg);
            if (d.ownerId) pushTimeline(d.ownerId, id, msg);
            if (d.driverId) pushTimeline(d.driverId, id, msg);
          }
          if (typeof pushToast === 'function') {
            pushToast(d.driverId, `📦 Delivery approved with ₱${deliveryPayment.toLocaleString()} payment.`);
            pushToast(d.ownerId, `📤 ${d.product || 'item'} is now out for delivery.`);
            pushToast(d.buyerId, `🚚 Your order ${d.product || ''} is now on its way!`);
          }

          Swal.fire('Approved', `Moved to On-Process with ₱${deliveryPayment.toFixed(2)} delivery payment.`, 'success');

          if (typeof loadOnProcess === 'function') loadOnProcess();

          card.classList.add('fade-out');
          setTimeout(() => card.remove(), 400);

        } catch (err) {
          console.error('Approve delivery error:', err);
          Swal.fire('Error', err.message || 'An error occurred during approval.', 'error');
        }
      };

      // ❌ DECLINE BUTTON
      const declineBtn = document.createElement('button');
      declineBtn.className = 'round-btn admin-decline';
      declineBtn.innerHTML = `<i class="fas fa-times"></i>`;
      declineBtn.title = 'Decline Delivery';

      declineBtn.onclick = async () => {
        try {
          const { value: reason } = await Swal.fire({
            title: 'Decline this delivery?',
            text: 'Provide a reason for declining this delivery:',
            input: 'text',
            inputPlaceholder: 'Enter reason...',
            showCancelButton: true,
            confirmButtonText: 'Decline'
          });

          if (reason === undefined) return;
          const failReason = reason.trim() || 'No reason provided';

          const reset = {
            ...d,
            status: 'WaitingForDriver',
            declinedAt: Date.now(),
            declineReason: failReason
          };

          const updates = {};
          updates[`pendingDeliveries/${id}`] = reset;
          updates[`onProcess/${id}`] = null;
          updates[`orders/${id}`] = null;

          await database.ref().update(updates);

          await database.ref('adminActivity').push({
            type: 'deliveryDeclined',
            message: `❌ Declined ${d.product || 'item'} by ${d.driverName || 'driver'} (Reason: ${failReason})`,
            timestamp: Date.now()
          });

          Swal.fire('Declined', 'Delivery returned for reassignment.', 'info');
          card.classList.add('fade-out');
          setTimeout(() => card.remove(), 400);

        } catch (err) {
          console.error('Decline delivery error:', err);
          Swal.fire('Error', err.message || 'An error occurred during decline.', 'error');
        }
      };

      actions.appendChild(approveBtn);
      actions.appendChild(declineBtn);
      container.appendChild(card);
    }

    if (!found) {
      container.innerHTML = `<div class="empty-state">No pending deliveries for approval.</div>`;
    }
  });
}

// ✅ ADMIN: Load & Manage Wholesaler Applications
function loadApplications() {
  const list = document.getElementById('applicationsList'); // ensure this ID exists in HTML
  if (!list) return;
  list.innerHTML = '';

  const ref = database.ref('applications');
  if (listeners['applications']) listeners['applications'].off();
  listeners['applications'] = ref;

  ref.on('value', snap => {
    list.innerHTML = '';

    if (!snap.exists()) {
      list.innerHTML = `<div class="empty-state">No wholesaler applications found.</div>`;
      return;
    }

    let hasPending = false;

    snap.forEach(child => {
      const app = child.val();
      const id = child.key;

      // Show all applications (pending, approved, declined)
      const status = app.status || 'pending';
      if (status === 'pending') hasPending = true;

      const div = document.createElement('div');
      div.className = 'orders-card';
      div.innerHTML = `
        <div>
          <h4>${app.name || 'Unnamed User'}</h4>
          <p><strong>Requested Role:</strong> ${app.roleRequested || 'Wholesaler'}</p>
          <p><strong>Reason:</strong> ${app.reason || 'No reason provided.'}</p>
          <p><strong>Status:</strong> <span class="status ${status.toLowerCase()}">${status}</span></p>
          ${app.declineReason ? `<p><em>Decline reason:</em> ${app.declineReason}</p>` : ''}
        </div>
        <div class="card-actions">
          ${
            status === 'pending'
              ? `
                <button class="admin-approve" title="Approve"><i class="fas fa-check"></i></button>
                <button class="admin-decline" title="Decline"><i class="fas fa-times"></i></button>
              `
              : `<button class="round-btn" disabled>${status}</button>`
          }
        </div>
      `;

      // ✅ Approve
      const approveBtn = div.querySelector('.admin-approve');
      if (approveBtn) {
        approveBtn.addEventListener('click', async () => {
          const confirm = await Swal.fire({
            title: 'Approve Application?',
            text: `${app.name} will become a Wholesaler (Buy & Sell access).`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Approve',
          });
          if (!confirm.isConfirmed) return;

          try {
            const roleSnap = await database.ref('users/' + id + '/role').once('value');
            const currentRole = roleSnap.val();

            if (currentRole === 'admin') {
              Swal.fire('Access Denied', 'Admins cannot change their own role.', 'warning');
              return;
            }

            // ✅ Update both role and application
            await database.ref('users/' + id + '/role').set('wholesaler');
            await database.ref('applications/' + id).update({
              status: 'approved',
              approvedAt: Date.now()
            });

            // 🟢 Log history
            await database.ref(`transactions/${id}/history`).push({
              type: 'Application',
              name: app.name || 'User',
              result: 'Approved as Wholesaler',
              timestamp: Date.now(),
            });

            Swal.fire('Approved', `${app.name} is now a Wholesaler.`, 'success');
          } catch (err) {
            Swal.fire('Error', err.message, 'error');
          }
        });
      }

      // ❌ Decline
      const declineBtn = div.querySelector('.admin-decline');
      if (declineBtn) {
        declineBtn.addEventListener('click', async () => {
          const { value: declineReason } = await Swal.fire({
            title: 'Reason for Decline',
            input: 'text',
            inputPlaceholder: 'Enter decline reason...',
            showCancelButton: true,
          });

          if (!declineReason) return;

          try {
            await database.ref('applications/' + id).update({
              status: 'declined',
              declineReason,
              declinedAt: Date.now(),
            });

            // 🟢 Log history
            await database.ref(`transactions/${id}/history`).push({
              type: 'Application',
              name: app.name || 'User',
              result: 'Declined: ' + declineReason,
              timestamp: Date.now(),
            });

            Swal.fire('Declined', `${app.name}'s application was declined.`, 'info');
          } catch (err) {
            Swal.fire('Error', err.message, 'error');
          }
        });
      }

      list.appendChild(div);
    });

    if (!hasPending) {
      const noPending = document.createElement('div');
      noPending.className = 'empty-state';
      noPending.textContent = 'No pending applications right now.';
      list.appendChild(noPending);
    }
  });
}

// =========== FARMER ACTIONS (approve/decline) ===========
function farmerApproveRequest(id, p) {
  if (!id || !p) return;

  // --- DELIVERY ---
  if (p.type === 'delivery') {
    Swal.fire({
      title: 'Set Delivery Fee',
      input: 'number',
      inputLabel: 'Enter the delivery fee (₱)',
      inputPlaceholder: 'e.g. 50',
      inputAttributes: { min: 0 },
      showCancelButton: true,
      confirmButtonText: 'Approve',
      cancelButtonText: 'Cancel'
    }).then(result => {
      if (result.isConfirmed) {
        const deliveryFee = Number(result.value) || 0;
        const totalPrice = Number(p.price || 0) * Number(p.qty || 0);
        const totalPayment = totalPrice + deliveryFee;

        database.ref('pendingRequests/' + id).remove().catch(()=>{});

        const updated = { 
          ...p, 
          status: 'deliveryreqondelivery', 
          deliveryFee,
          totalPrice,
          totalPayment,
          approvedBy: auth.currentUser?.uid || 'farmer',
          approvedAt: Date.now()
        };

        if (p.userId) {
          database.ref('deliveries/' + p.userId + '/' + id).set(updated).catch(()=>{});
        }
        if (p.ownerId) {
          database.ref('deliveries/' + p.ownerId + '/' + id).set(updated).catch(()=>{});
        }

        database.ref('onProcess/' + id).set(updated).catch(()=>{});

        addActivity(`Farmer approved delivery: ${p.product || ''} total ₱${totalPayment}`);
        Swal.fire('Approved','Delivery approved with fee & total payment calculated','success');
      }
    });
    return;
  }

  // --- STOCK ---
  if (p.type === 'stock') {
    database.ref('pendingRequests/' + id).remove().catch(()=>{});
    const updated = { ...p, status: 'approved' };
    database.ref('stocks/' + id).set(updated).catch(()=>{});
    addActivity("Farmer approved stock: " + (p.product || 'item'));
    Swal.fire('Approved','Stock approved and added to marketplace','success');
    return;
  }

  // --- ORDER ---
  if (p.type === 'order') {
    database.ref('pendingRequests/' + id).remove().catch(()=>{});

    const totalPrice = Number(p.price || 0) * Number(p.qty || 0);

    const updated = { 
      ...p, 
      status: 'orderondelivery',
      totalPrice,
      approvedBy: auth.currentUser?.uid || 'farmer',
      approvedAt: Date.now()
    };

    if (p.ownerId) {
      database.ref('orders/' + p.ownerId + '/' + id).remove().catch(()=>{});
      database.ref('deliveries/' + p.ownerId + '/' + id).set(updated).catch(()=>{});
    }

    if (p.userId) {
      database.ref('orders/' + p.userId + '/' + id).remove().catch(()=>{});
      database.ref('deliveries/' + p.userId + '/' + id).set(updated).catch(()=>{});
    }

    database.ref('onProcess/' + id).set(updated).catch(()=>{});

    addActivity("Farmer approved order: " + (p.product || 'item') + " total ₱" + totalPrice);
    Swal.fire('Approved','Order approved and total price calculated','success');
    return;
  }
}


function farmerDeclineRequest(id, p) {
  if (!id || !p) return;

  Swal.fire({
    title: 'Decline Request',
    input: 'text',
    inputLabel: 'Reason for declining',
    inputPlaceholder: 'Enter reason...',
    inputAttributes: { maxlength: 200 },
    showCancelButton: true,
    confirmButtonText: 'Decline',
    cancelButtonText: 'Cancel',
    inputValidator: (value) => { if (!value) return 'You must provide a reason!'; }
  }).then(result => {
    if (result.isConfirmed) {
      const reason = result.value;
      database.ref('pendingRequests/' + id).remove().catch(()=>{});

      const declined = { 
        ...p, 
        status: 'declined', 
        declineReason: reason, 
        declinedAt: Date.now() 
      };

      if (p.type === 'delivery') {
        if (p.userId) {
          database.ref('deliveries/' + p.userId + '/' + id).remove().catch(()=>{});
          database.ref('history/' + p.userId + '/' + id).set(declined).catch(()=>{});
        }
        if (p.ownerId) {
          database.ref('deliveries/' + p.ownerId + '/' + id).remove().catch(()=>{});
          database.ref('history/' + p.ownerId + '/' + id).set(declined).catch(()=>{});
        }
        database.ref('adminHistory/' + id).set(declined).catch(()=>{});
        addActivity("Farmer declined delivery: " + (p.product || 'item') + " — " + reason);
      }

      else if (p.type === 'stock') {
        database.ref('declined/' + id).set(declined).catch(()=>{});
        addActivity("Farmer declined stock: " + (p.product || 'item') + " — " + reason);
      }

      else if (p.type === 'order') {
        if (p.userId) {
          database.ref('orders/' + p.userId + '/' + id).remove().catch(()=>{});
          database.ref('history/' + p.userId + '/' + id).set(declined).catch(()=>{});
        }
        if (p.ownerId) {
          database.ref('orders/' + p.ownerId + '/' + id).remove().catch(()=>{});
          database.ref('history/' + p.ownerId + '/' + id).set(declined).catch(()=>{});
        }
        database.ref('adminHistory/' + id).set(declined).catch(()=>{});
        addActivity("Farmer declined order: " + (p.product || 'item') + " — " + reason);
      }

      Swal.fire('Declined','Request declined with reason: ' + reason,'info');
    }
  });
}

// ======================================================
// ✅ ADMIN APPROVE STOCK (adds 24-hour expiry timer visible in Buy tab)
// ======================================================
function adminApproveStock(id, p) {
  // Remove from pending
  database.ref('pendingRequests/' + id).remove().catch(() => {});

  const now = Date.now();
  const expiryAt = now + 24 * 60 * 60 * 1000; // 24 hours from approval

  // Build updated stock data
  const updated = {
    ...p,
    status: 'approved',
    approvedAt: now,
    expiryAt: expiryAt,
    visible: true // ensures it appears in Buy tab immediately
  };

  // ✅ Ensure owner info exists
  if (!updated.ownerId && p.uid) updated.ownerId = p.uid;
  if (!updated.ownerName && p.name) updated.ownerName = p.name;

  // Save to stocks
  database.ref('stocks/' + id).set(updated)
    .then(() => {
      addActivity(`Admin approved stock: ${p.product || 'item'} (expires in 24h)`);

      // Optional: notify farmer
      if (p.ownerId)
        pushToast(p.ownerId, `✅ Your product "${p.product}" was approved and will be listed for 24 hours.`);

      Swal.fire(
        'Approved',
        'Stock is now live in marketplace (expires in 24 hours)',
        'success'
      );
    })
    .catch(err => {
      console.error('Approve stock error:', err);
      Swal.fire('Error', err.message || 'Failed to approve stock', 'error');
    });
}

// ======================================================
// ❌ ADMIN DECLINE STOCK
// ======================================================
function adminDeclineStock(id, p) {
  Swal.fire({
    title: 'Decline Reason',
    input: 'text',
    inputLabel: 'Why is this stock declined?',
    showCancelButton: true,
    confirmButtonText: 'Decline'
  }).then(result => {
    if (result.isConfirmed) {
      const reason = result.value || "No reason provided";
      database.ref('pendingRequests/' + id).remove();
      database.ref('declined/' + id).set({ ...p, declinedReason: reason });
      addActivity("Admin declined stock: " + (p.product || 'item') + " — " + reason);
      Swal.fire('Declined', 'Stock request declined', 'info');
    }
  });
}

// =========================================================
// 🕒 AUTO-EXPIRE APPROVED FARMER STOCKS AFTER 24 HOURS
// =========================================================
function checkExpiredStocks() {
  const now = Date.now();
  const ref = database.ref('stocks');
  ref.once('value', snap => {
    if (!snap.exists()) return;

    snap.forEach(child => {
      const stock = child.val();
      const id = child.key;

      // Check if stock is approved and expired
      if (stock.status === 'approved' && stock.expiryAt && now >= stock.expiryAt) {
        const updates = {};

        // Remove from active stocks
        updates[`stocks/${id}`] = null;

        // Move to farmer's history only
        if (stock.ownerId) {
          updates[`history/${stock.ownerId}/${id}`] = {
            ...stock,
            status: 'expired',
            expiredAt: now
          };
        }

        // Apply database update
        database.ref().update(updates).then(() => {
          console.log(`Stock ${id} expired and moved to history.`);
          pushToast(stock.ownerId, `⏰ Your product "${stock.product}" has expired and was moved to history.`);
        }).catch(err => console.error('Expiry update error:', err));
      }
    });
  });
}

// 🔁 Run the check every minute (60,000 ms)
setInterval(checkExpiredStocks, 60 * 1000);

// 🕒 Run once immediately when admin logs in (optional)
if (typeof currentUserRole !== 'undefined' && currentUserRole === 'admin') {
  checkExpiredStocks();
}

// =========================================================
// 🚚 ADMIN APPROVES ORDER → Moves to Pending Deliveries
// =========================================================
function adminApproveOrder(id, orderData) {
  // Confirm approval
  Swal.fire({
    title: 'Approve this order for delivery?',
    text: 'This will move the order to the delivery queue for drivers.',
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: 'Approve'
  }).then(res => {
    if (!res.isConfirmed) return;

    // Create a delivery object for drivers
    const delivery = {
      ...orderData,
      type: 'delivery',
      status: 'WaitingForDriver',
      movedToDeliveryAt: Date.now()
    };

    // ✅ Move to pendingDeliveries
    database.ref('pendingDeliveries/' + id).set(delivery)
      .then(() => {
        // 🧹 Remove from pendingRequests
        return database.ref('pendingRequests/' + id).remove();
      })
      .then(() => {
        Swal.fire('Approved', 'Order moved to Pending Deliveries.', 'success');
      })
      .catch(err => {
        Swal.fire('Error', err.message, 'error');
      });
  });
}

// ================= ON PROCESS (shows driver info + adds timeline for ItemOutForDelivery) =================
function loadOnProcess() {
  if (!onProcessList) return;
  onProcessList.innerHTML = '';

  const ref = database.ref('onProcess');
  if (listeners['onProcess']) try { listeners['onProcess'].off(); } catch (e) {}
  listeners['onProcess'] = ref;

  ref.on('value', async (snap) => {
    try {
      onProcessList.innerHTML = '';
      let count = 0;

      if (!snap.exists()) {
        onProcessList.innerHTML = `<div class="empty-state">No items on process.</div>`;
        if (adminOnProcessCountEl) adminOnProcessCountEl.textContent = '0 (empty)';
        updateCartCounts();
        return;
      }

      const data = snap.val();

      for (const id of Object.keys(data)) {
        const p = data[id];
        const validStatuses = [
          'NeedAdminApproval',
          'DeliveredPendingAdmin',
          'OnDelivery',
          'ItemOutForDelivery',
          'Processing',
          'FailedDelivery'
        ];
        if (!validStatuses.includes(p.status)) continue;

        // 🟢 Sync deliveries when out for delivery
        if (p.status === 'ItemOutForDelivery') {
          const updates = {};
          const time = Date.now();
          if (p.buyerId)
            updates[`deliveries/${p.buyerId}/${id}`] = { ...p, viewType: 'buyer', movedToDeliveryAt: time };
          if (p.ownerId)
            updates[`deliveries/${p.ownerId}/${id}`] = { ...p, viewType: 'owner', movedToDeliveryAt: time };
          if (p.driverId)
            updates[`deliveries/${p.driverId}/${id}`] = { ...p, viewType: 'driver', movedToDeliveryAt: time };

          if (Object.keys(updates).length) {
            try {
              await database.ref().update(updates);
              const timelineMsg = `🚚 Item "${p.product || 'item'}" is now out for delivery.`;
              if (typeof pushTimeline === 'function') {
                pushTimeline('admin', id, timelineMsg);
                if (p.buyerId) pushTimeline(p.buyerId, id, timelineMsg);
                if (p.ownerId) pushTimeline(p.ownerId, id, timelineMsg);
                if (p.driverId) pushTimeline(p.driverId, id, timelineMsg);
              }

              if (typeof pushToast === 'function') {
                pushToast(p.driverId, `🚚 You have a new delivery: ${p.product || 'item'}.`);
                pushToast(p.buyerId, `📦 Your order ${p.product || 'item'} is out for delivery.`);
                pushToast(p.ownerId, `📤 Your item ${p.product || 'item'} is being delivered.`);
              }
            } catch (e) {
              console.warn('deliveries sync failed', e);
            }
          }
        }

        // 🧱 Build Card
        count++;
        const div = document.createElement('div');
        div.className = 'orders-card';

        const price = Number(p.price) || 0;
        const qty = Number(p.qty) || 0;
        const deliveryFee = Number(p.deliveryFee) || 0;
        const deliveryPayment = Number(p.deliveryPayment) || 0;
        const totalPayment = (price * qty) + deliveryFee + deliveryPayment;

        div.innerHTML = `
          <div>
            <p><strong>Transaction ID:</strong> ${p.transactionId || id}</p>
            <h4 style="font-weight:bold;text-transform:uppercase;">${p.product || 'Item'}</h4>
            <p><strong>Quantity:</strong> ${qty} ${p.price ? `| ₱${p.price.toLocaleString()} each` : ''}</p>

            <hr>
            <h4>🛍️ Buyer Information</h4>
            <p><strong>Name:</strong> ${p.buyerName || 'N/A'}</p>
            <p><strong>Address:</strong> ${p.buyerAddress || p.destination || 'Unknown'}</p>
            <p><strong>Phone:</strong> ${p.buyerPhone || 'N/A'}</p>

            <hr>
            <h4>🏪 Seller Information</h4>
            <p><strong>Name:</strong> ${p.ownerName || 'N/A'}</p>
            <p><strong>Address:</strong> ${p.ownerAddress || 'Unknown'}</p>
            <p><strong>Phone:</strong> ${p.ownerPhone || 'N/A'}</p>

            <hr>
            <h4>🚚 Driver Information</h4>
            <p><strong>Name:</strong> ${p.driverName || 'Not yet assigned'}</p>
            <p><strong>Phone:</strong> ${p.driverPhone || 'N/A'}</p>
            ${p.driverVehicle ? `<p><strong>Vehicle:</strong> ${p.driverVehicle}</p>` : ''}
            ${p.driverPlate ? `<p><strong>Plate No.:</strong> ${p.driverPlate}</p>` : ''}

            <hr>
            <h4>💵 Payment Details</h4>
            <p><strong>Item Cost:</strong> ₱${(p.price * qty).toLocaleString()}</p>
            <p><strong>Delivery Payment (Admin Input):</strong> ₱${deliveryPayment.toLocaleString()}</p>
            <h3 style="margin-top:10px;color:green;">💰 Total: ₱${totalPayment.toLocaleString()}</h3>

            <hr>
            <p><strong>Status:</strong> ${p.status}</p>
          </div>
        `;

        const actions = document.createElement('div');
        actions.className = 'card-actions';

        // ✅ ADMIN - Confirm Delivered
        if (currentUserRole === 'admin' && p.status === 'DeliveredPendingAdmin') {
          const confirmBtn = document.createElement('button');
          confirmBtn.className = 'round-btn approve';
          confirmBtn.innerHTML = '<i class="fas fa-box"></i>';
          confirmBtn.title = 'Confirm Delivered';
          confirmBtn.onclick = () => adminConfirmDelivered(id, p);
          actions.appendChild(confirmBtn);
        }

        // 🔴 ADMIN - Review Failed
        if (currentUserRole === 'admin' && p.status === 'FailedDelivery') {
          const failedBtn = document.createElement('button');
          failedBtn.className = 'round-btn admin-fail';
          failedBtn.innerHTML = '<i class="fas fa-times-circle"></i>';
          failedBtn.title = 'Review Failed Delivery';
          failedBtn.onclick = () => {
            Swal.fire({
              title: 'Confirm mark as Failed?',
              text: 'This will move the record to Admin History.',
              icon: 'warning',
              showCancelButton: true,
              confirmButtonText: 'Confirm'
            }).then(res => {
              if (!res.isConfirmed) return;
              const updated = { ...p, status: 'FailedByAdmin', reviewedAt: Date.now() };
              const updates = {};
              updates[`adminHistory/${id}`] = updated;
              updates[`onProcess/${id}`] = null;
              if (p.driverId) updates[`deliveries/${p.driverId}/${id}`] = updated;
              if (p.buyerId) updates[`deliveries/${p.buyerId}/${id}`] = updated;
              if (p.ownerId) updates[`deliveries/${p.ownerId}/${id}`] = updated;
              database.ref().update(updates);
              pushTimeline('admin', id, 'Admin confirmed delivery failure.');
              Swal.fire('Marked', 'Moved to Admin History as failed.', 'info');
            });
          };
          actions.appendChild(failedBtn);
        }

        // 🟡 ADMIN - Approve with Delivery Payment Input
        if (currentUserRole === 'admin' && p.status === 'NeedAdminApproval') {
          const approveBtn = document.createElement('button');
          approveBtn.className = 'round-btn admin-approve';
          approveBtn.innerHTML = `<i class="fas fa-check"></i>`;
          approveBtn.title = 'Approve Delivery';

          approveBtn.onclick = async () => {
            try {
              const baseTotal = (Number(p.price) || 0) * (Number(p.qty) || 0) + (Number(p.deliveryFee) || 0);

              const { value: deliveryPayment } = await Swal.fire({
                title: 'Approve Delivery Request',
                input: 'number',
                inputPlaceholder: 'Enter Delivery Payment (₱)',
                inputAttributes: { min: 1, step: '0.01' },
                showCancelButton: true,
                confirmButtonText: 'Approve'
              });

              if (deliveryPayment === undefined) return;

              const time = Date.now();
              const totalPayment = baseTotal + Number(deliveryPayment);

              const approved = {
                ...p,
                status: 'ItemOutForDelivery',
                deliveryPayment: Number(deliveryPayment),
                totalPayment,
                approvedAt: time,
                approvedBy: auth.currentUser?.uid || 'admin'
              };

              const updates = {};
              updates[`onProcess/${id}`] = approved;

              if (p.buyerId)
                updates[`deliveries/${p.buyerId}/${id}`] = { ...approved, viewType: 'buyer', movedToDeliveryAt: time };
              if (p.ownerId)
                updates[`deliveries/${p.ownerId}/${id}`] = { ...approved, viewType: 'owner', movedToDeliveryAt: time };
              if (p.driverId)
                updates[`deliveries/${p.driverId}/${id}`] = { ...approved, viewType: 'driver', movedToDeliveryAt: time };

              await database.ref().update(updates);

              const timelineMsg = `🚚 Admin approved delivery for ${p.product || 'item'} with ₱${Number(deliveryPayment).toLocaleString()} delivery payment.`;
              if (typeof pushTimeline === 'function') {
                pushTimeline('admin', id, timelineMsg);
                if (p.buyerId) pushTimeline(p.buyerId, id, timelineMsg);
                if (p.ownerId) pushTimeline(p.ownerId, id, timelineMsg);
                if (p.driverId) pushTimeline(p.driverId, id, timelineMsg);
              }

              if (typeof pushToast === 'function') {
                pushToast(p.driverId, `📦 New delivery approved with ₱${Number(deliveryPayment).toLocaleString()} payment.`);
                pushToast(p.ownerId, `📤 Your item ${p.product || ''} is now out for delivery.`);
                pushToast(p.buyerId, `📦 Your order ${p.product || ''} is now on its way!`);
              }

              Swal.fire('Approved!', `Delivery approved with ₱${Number(deliveryPayment).toLocaleString()} payment.`, 'success');
              if (typeof loadOnProcess === 'function') loadOnProcess();

            } catch (err) {
              console.error('Approval error:', err);
              Swal.fire('Error', err.message || 'An error occurred while approving delivery.', 'error');
            }
          };

          const declineBtn = document.createElement('button');
          declineBtn.className = 'round-btn admin-decline';
          declineBtn.innerHTML = `<i class="fas fa-times"></i>`;
          declineBtn.title = 'Decline Delivery';
          declineBtn.onclick = async () => {
            const { value: reason } = await Swal.fire({
              title: 'Reason for Decline',
              input: 'text',
              inputPlaceholder: 'Enter reason...',
              showCancelButton: true,
              confirmButtonText: 'Submit'
            });
            if (!reason) return;
            const declined = { ...p, status: 'DeclinedByAdmin', reason, declinedAt: Date.now() };
            const updates = {};
            updates[`adminHistory/${id}`] = declined;
            updates[`onProcess/${id}`] = null;
            await database.ref().update(updates);
            Swal.fire('Declined', 'Delivery moved to Admin History.', 'info');
          };

          actions.appendChild(approveBtn);
          actions.appendChild(declineBtn);
        }

        // 🚚 DRIVER ACTIONS (✅ simplified)
        if (
          ['driver', 'driverin', 'driverout'].includes((currentUserRole || '').toLowerCase()) &&
          ['OnDelivery', 'ItemOutForDelivery'].includes(p.status) &&
          p.driverId === auth.currentUser?.uid
        ) {
          const successBtn = document.createElement('button');
          successBtn.className = 'round-btn admin-success';
          successBtn.textContent = 'Success';
          successBtn.onclick = async () => {
            try {
              await finalizeDelivery(id, p, 'Delivered');
              Swal.fire('Delivered!', 'Delivery marked as successful.', 'success');
            } catch (err) {
              console.error('Driver success error:', err);
              Swal.fire('Error', err.message || 'Something went wrong confirming delivery.', 'error');
            }
          };

          const failBtn = document.createElement('button');
          failBtn.className = 'round-btn admin-fail';
          failBtn.textContent = 'Failed';
          failBtn.onclick = async () => {
            try {
              const { value: failReason } = await Swal.fire({
                title: 'Mark Delivery as Failed?',
                input: 'text',
                inputPlaceholder: 'Enter reason...',
                showCancelButton: true,
                confirmButtonText: 'Confirm'
              });
              if (failReason === undefined) return;
              await finalizeDelivery(id, p, 'Failed', failReason);
            } catch (err) {
              console.error('Driver fail error:', err);
              Swal.fire('Error', err.message || 'Something went wrong marking failure.', 'error');
            }
          };

          actions.appendChild(successBtn);
          actions.appendChild(failBtn);
        }

        div.appendChild(actions);
        onProcessList.appendChild(div);
      }

      if (adminOnProcessCountEl) adminOnProcessCountEl.textContent = count > 0 ? count : '0 (empty)';
      updateCartCounts();
    } catch (err) {
      console.error('loadOnProcess error:', err);
      onProcessList.innerHTML = `<div class="empty-state">Error loading items.</div>`;
    }
  });
}
// =====================================================
// ♻️ RESTORE SELLER STOCK (after failed or canceled order)
// - Updates both `stocks/{productId}.qty` and
//   `display/{ownerId}/{productId}/stock` when present.
// - Uses _lastRestore flags to avoid double-restores.
// =====================================================
async function restoreSellerStock(orderData, transactionId) {
  try {
    if (!orderData?.ownerId || !orderData?.productId || !orderData?.qty) {
      console.warn("⚠️ Missing data for restock:", orderData);
      return;
    }

    const qtyToReturn = Number(orderData.qty) || 0;
    const ownerId = orderData.ownerId;
    const productId = orderData.productId;

    // ---- 1) Try to restore stocks/{productId}.qty (Buy tab)
    try {
      const stocksPath = `stocks/${productId}`;
      const stocksRef = database.ref(stocksPath);
      const stocksSnap = await stocksRef.once('value');

      const restoreFlagRefStocks = database.ref(`${stocksPath}/_lastRestore`);
      const restoreFlagSnapStocks = await restoreFlagRefStocks.once('value');
      const lastRestoreStocks = restoreFlagSnapStocks.val();
      const alreadyRestoredStocks = lastRestoreStocks && lastRestoreStocks === transactionId;

      if (!alreadyRestoredStocks) {
        if (stocksSnap.exists()) {
          // update qty field if present
          const current = stocksSnap.val();
          const newQty = (Number(current.qty) || 0) + qtyToReturn;
          await stocksRef.update({ qty: newQty });
          await restoreFlagRefStocks.set(transactionId);
          console.log(`♻️ Restored ${qtyToReturn}KG to stocks/${productId} (newQty=${newQty})`);
        } else {
          // create a minimal stock entry (safe fallback)
          const restockData = {
            ownerId: ownerId,
            ownerName: orderData.ownerName || '',
            ownerAddress: orderData.ownerAddress || '',
            product: orderData.product || '',
            price: orderData.price || 0,
            qty: qtyToReturn,
            status: 'approved',
            approvedAt: Date.now()
          };
          await stocksRef.set(restockData);
          await restoreFlagRefStocks.set(transactionId);
          console.log(`♻️ Created stocks/${productId} with qty=${qtyToReturn}`);
        }
      } else {
        console.log(`⚠️ stocks/${productId} already restored for ${transactionId}, skipping.`);
      }
    } catch (err) {
      console.warn('⚠️ stocks/ restore failed:', err);
    }

    // ---- 2) Try to restore display/{ownerId}/{productId}/stock (other UI)
    try {
      const displayPath = `display/${ownerId}/${productId}`;
      const stockRef = database.ref(`${displayPath}/stock`);
      const stockSnap = await stockRef.once('value');

      const restoreFlagRef = database.ref(`${displayPath}/_lastRestore`);
      const restoreFlagSnap = await restoreFlagRef.once('value');
      const lastRestore = restoreFlagSnap.val();
      const alreadyRestored = lastRestore && lastRestore === transactionId;

      if (!alreadyRestored) {
        const currentStock = Number(stockSnap.val() || 0);
        await stockRef.set(currentStock + qtyToReturn);
        await restoreFlagRef.set(transactionId);
        console.log(`🔁 Restored ${qtyToReturn} to ${displayPath}/stock (new=${currentStock + qtyToReturn})`);
      } else {
        console.log(`⚠️ display/${ownerId}/${productId} already restored for ${transactionId}, skipping.`);
      }
    } catch (err) {
      console.warn('⚠️ display/ restore failed:', err);
    }

    // 🔄 Trigger live UI refresh if buy tab is open
    if (typeof loadBuyTabItems === 'function') loadStocksAndSellList(auth.currentUser?.uid);


    // optional: push timeline for owner
    if (typeof pushTimeline === 'function') {
      pushTimeline(orderData.ownerId, transactionId, `🔁 Stock restored: +${qtyToReturn} (order returned)`);
    }

  } catch (err) {
    console.error('❌ Failed to restore seller stock:', err);
  }
}

// =========================================================
// 🚚 FINALIZE DELIVERY (Driver marks success or failure)
// ✅ Auto credit adjustment: +10 success / -5 fail (min 0, max 100)
// =========================================================
async function finalizeDelivery(transactionId, data, result, btnElement = null) {
  const isDelivered = result === 'Delivered';

  // 🧩 Safe helper for updating button state
  const safeButton = (state = {}) => {
    if (!btnElement || typeof btnElement !== 'object') return;
    try {
      if ('disabled' in state) btnElement.disabled = state.disabled;
      if ('text' in state && btnElement.innerText !== undefined)
        btnElement.innerText = state.text;
      if ('opacity' in state && btnElement.style)
        btnElement.style.opacity = state.opacity;
    } catch (e) {
      console.warn('⚠️ Button update skipped:', e);
    }
  };

  try {
    // 🔒 Prevent double clicks
    safeButton({
      disabled: true,
      text: isDelivered ? 'Processing…' : 'Updating…',
      opacity: '0.7'
    });

    let failReason = '';
    let paymentReceived = 0;

    // 🔴 FAILED DELIVERY
    if (!isDelivered) {
      const { value } = await Swal.fire({
        title: 'Mark as Failed?',
        input: 'text',
        inputPlaceholder: 'Enter failure reason...',
        showCancelButton: true,
        confirmButtonText: 'Confirm'
      });

      if (value === undefined)
        return safeButton({
          disabled: false,
          text: 'Mark as Failed',
          opacity: '1'
        });

      failReason = value.trim() || 'No reason provided';
    }

    // 🟢 SUCCESSFUL DELIVERY
    else {
      const { value: payment } = await Swal.fire({
        title: 'Enter Payment Received (₱)',
        input: 'number',
        inputPlaceholder: 'e.g. 500',
        showCancelButton: true,
        confirmButtonText: 'Mark as Delivered',
        inputAttributes: { min: 0, step: 'any' }
      });

      if (payment === undefined)
        return safeButton({
          disabled: false,
          text: 'Delivered',
          opacity: '1'
        });

      paymentReceived = Number(payment);
      if (isNaN(paymentReceived)) paymentReceived = 0;
    }

    // 🧮 Compute totals safely
    const price = Number(data.price) || 0;
    const qty = Number(data.qty) || 0;
    const deliveryFee = Number(data.deliveryFee) || 0;
    const deliveryPayment = Number(data.deliveryPayment) || 0;
    const totalPayment = price * qty + deliveryFee + deliveryPayment;
    const uid = auth.currentUser?.uid || data.driverId;
    const time = Date.now();

    // ✅ Updated record
    const record = {
      ...data,
      status: isDelivered ? 'DeliveredPendingAdmin' : 'FailedDelivery',
      finalizedAt: time,
      finalizedBy: uid,
      failReason,
      paymentReceived,
      deliveryPayment,
      totalPayment,
      driverId: data.driverId || uid,
      driverName: data.driverName || data.riderName || 'Assigned Driver'
    };

    // =====================================================
    // 🗂️ DATABASE UPDATES (deliveries + onProcess)
    // =====================================================
    const updates = {};
    updates[`onProcess/${transactionId}`] = record;
    if (data.buyerId)
      updates[`deliveries/${data.buyerId}/${transactionId}`] = record;
    if (data.ownerId)
      updates[`deliveries/${data.ownerId}/${transactionId}`] = record;
    if (data.driverId)
      updates[`deliveries/${data.driverId}/${transactionId}`] = record;

    // =====================================================
    // 🧾 Add to HISTORY for all roles immediately
    // =====================================================
    updates[`history/admin/${transactionId}`] = record;
    if (data.buyerId)
      updates[`history/${data.buyerId}/${transactionId}`] = record;
    if (data.ownerId)
      updates[`history/${data.ownerId}/${transactionId}`] = record;
    if (data.driverId)
      updates[`history/${data.driverId}/${transactionId}`] = record;

    // =====================================================
    // 🔁 Restore stock if FAILED
    // =====================================================
    if (!isDelivered && data.ownerId && data.productId && qty > 0) {
      try {
        const productPath = `display/${data.ownerId}/${data.productId}`;
        const stockRef = database.ref(`${productPath}/stock`);
        const restoreFlagRef = database.ref(`${productPath}/_lastRestore`);

        const [stockSnap, restoreFlagSnap] = await Promise.all([
          stockRef.once('value'),
          restoreFlagRef.once('value')
        ]);

        const currentStock = Number(stockSnap.val() || 0);
        const lastRestore = restoreFlagSnap.val();
        const alreadyRestored = lastRestore && lastRestore === transactionId;

        if (!alreadyRestored) {
          await stockRef.set(currentStock + qty);
          await restoreFlagRef.set(transactionId);
          console.log(`🔁 Restored ${qty} stock to seller ${data.ownerId}.`);
        } else {
          console.log(`⚠️ Stock already restored for ${transactionId}, skipping.`);
        }
      } catch (err) {
        console.warn('⚠️ Stock restore failed:', err);
      }
    }

    // ✅ Commit all updates atomically
    await database.ref().update(updates);

    // =====================================================
    // ♻️ RESTOCK ON FAILED DELIVERY (for Buy tab)
    // =====================================================
    if (!isDelivered) await restoreSellerStock(data, transactionId);

    // =====================================================
    // 🏆 CREDIT SCORE ADJUSTMENT
    // =====================================================
    if (data.ownerId) {
      try {
        const creditRef = database.ref(`users/${data.ownerId}/creditScore`);
        const snap = await creditRef.once('value');

        // Default starting score: 100
        let current = Number(snap.val());
        if (isNaN(current) || current <= 0) current = 100;

        // Add or subtract points
        let newScore = isDelivered ? current + 10 : current - 5;

        // Clamp between 0 and 100
        if (newScore > 100) newScore = 100;
        if (newScore < 0) newScore = 0;

        await creditRef.set(newScore);

        // Notification & logging
        const msg = isDelivered
          ? `🏆 Your product "${data.product}" was delivered successfully! Credit Score +10 (Now: ${newScore})`
          : `⚠️ Delivery for "${data.product}" failed. Credit Score -5 (Now: ${newScore})`;

        pushToast(data.ownerId, msg);
        console.log(`⭐ Credit score for ${data.ownerId} updated to ${newScore}`);
      } catch (err) {
        console.error('⚠️ Credit score update failed:', err);
      }
    }

    // =====================================================
    // 🔔 NOTIFICATIONS + TIMELINE
    // =====================================================
    const timeLabel = new Date(time).toLocaleString();
    const timelineMsg = isDelivered
      ? `📦 Driver marked "${data.product || 'item'}" as delivered at ${timeLabel}. Payment received: ₱${paymentReceived}.`
      : `❌ Delivery failed at ${timeLabel}. Reason: ${failReason}`;

    if (typeof pushTimeline === 'function') {
      pushTimeline('admin', transactionId, timelineMsg);
      if (data.buyerId) pushTimeline(data.buyerId, transactionId, timelineMsg);
      if (data.ownerId) pushTimeline(data.ownerId, transactionId, timelineMsg);
      if (data.driverId) pushTimeline(data.driverId, transactionId, timelineMsg);
    }

    if (typeof pushToast === 'function') {
      if (isDelivered) {
        pushToast('admin', `✅ ${record.driverName} marked ${data.product || 'item'} as delivered.`);
        pushToast(data.buyerId, `🎉 Your order "${data.product}" has been delivered!`);
      } else {
        pushToast('admin', `⚠️ Driver reported a failed delivery for ${transactionId}.`);
        pushToast(data.buyerId, `❌ Delivery failed for "${data.product}".`);
      }
    }

    // =====================================================
    // 🧹 CLEANUP + REFRESH
    // =====================================================
    await removeOrderEntriesForTransaction(transactionId, data);
    await updateDeliveriesBadgeForUser(auth.currentUser?.uid);
    if (typeof loadHistory === 'function') loadHistory();
    if (typeof loadDeliveries === 'function') loadDeliveries();
    if (typeof loadOnProcess === 'function') loadOnProcess();

    await Swal.fire(
      isDelivered ? 'Delivered!' : 'Failed',
      isDelivered
        ? 'Marked as delivered and credit score updated.'
        : 'Marked as failed and credit score deducted.',
      isDelivered ? 'success' : 'info'
    );
  } catch (err) {
    console.error('❌ Finalize delivery error:', err);
    Swal.fire('Error', err.message || 'An error occurred while finalizing delivery.', 'error');
  } finally {
    safeButton({
      disabled: false,
      text: isDelivered ? 'Delivered' : 'Mark as Failed',
      opacity: '1'
    });
  }
}



// =========================================================
// 🟢 ADMIN CONFIRM DELIVERED (FULL CLEANUP + HISTORY MOVE)
// ✅ Moves item to buyer/seller/driver histories
// ✅ Updates all related order statuses
// ✅ Cleans up all Deliveries (buyer/seller/driver)
// ✅ Removes pending + onProcess + empty branches
// ✅ Keeps timeline + notifications synced
// =========================================================
async function adminConfirmDelivered(transactionId, data) {
  try {
    const confirm = await Swal.fire({
      title: 'Confirm Delivered?',
      text: `Confirm delivery for "${data.product || 'Unknown Item'}"?`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Yes, Confirm'
    });

    if (!confirm.isConfirmed) return;

    const time = Date.now();
    const adminId = auth.currentUser?.uid || 'admin';

    // 🧮 Compute totals safely
    const price = Number(data.price) || 0;
    const qty = Number(data.qty) || 0;
    const deliveryFee = Number(data.deliveryFee) || 0;
    const deliveryPayment = Number(data.deliveryPayment) || 0;
    const totalPayment = (price * qty) + deliveryFee + deliveryPayment;

    // ✅ Final data record
    const finalized = {
      ...data,
      status: 'Completed',
      completedAt: time,
      confirmedBy: adminId,
      confirmationNote: 'Delivery confirmed by admin.',
      totalPayment,
      deliveryPayment,
      driverName: data.driverName || 'Unassigned Driver',
    };

    // =====================================================
    // 🗂️ DATABASE UPDATES
    // =====================================================
    const updates = {};

    // 🧾 Admin Transactions + History
    updates[`transactions/${transactionId}`] = finalized;
    updates[`adminHistory/${transactionId}`] = finalized;

    // 🧾 Buyer/Seller/Driver Histories
    if (data.buyerId) updates[`history/${data.buyerId}/${transactionId}`] = finalized;
    if (data.ownerId) updates[`history/${data.ownerId}/${transactionId}`] = finalized;
    if (data.driverId) updates[`history/${data.driverId}/${transactionId}`] = finalized;

    // 🧾 Update active Orders (Buyer/Seller)
    if (data.buyerId) {
      updates[`orders/${data.buyerId}/${transactionId}/status`] = 'Delivered';
      updates[`orders/${data.buyerId}/${transactionId}/deliveredAt`] = time;
    }
    if (data.ownerId) {
      updates[`orders/${data.ownerId}/${transactionId}/status`] = 'Delivered';
      updates[`orders/${data.ownerId}/${transactionId}/deliveredAt`] = time;
    }

    // 🚮 Cleanup Deliveries for Buyer/Seller/Driver
    if (data.buyerId) updates[`deliveries/${data.buyerId}/${transactionId}`] = null;
    if (data.ownerId) updates[`deliveries/${data.ownerId}/${transactionId}`] = null;
    if (data.driverId) updates[`deliveries/${data.driverId}/${transactionId}`] = null;

    // 🚮 Remove from Pending and OnProcess nodes
    updates[`onProcess/${transactionId}`] = null;
    updates[`pendingDeliveries/${transactionId}`] = null;
    updates[`pendingOrders/${transactionId}`] = null;

    // 🧾 Move to Delivery History (Driver)
    if (data.driverId) {
      updates[`deliveryHistory/${data.driverId}/${transactionId}`] = finalized;
    }

    // ✅ Atomic update
    await database.ref().update(updates);
// right after await database.ref().update(updates);
await removeOrderEntriesForTransaction(transactionId, data);

// update badges for buyer, owner, and driver (if present)
await updateDeliveriesBadgeForUser(data.driverId);
await updateDeliveriesBadgeForUser(data.buyerId);
await updateDeliveriesBadgeForUser(data.ownerId);

// refresh UIs
if (typeof loadHistory === 'function') loadHistory();
if (typeof loadDeliveries === 'function') loadDeliveries();
if (typeof loadOnProcess === 'function') loadOnProcess();

    // =====================================================
    // 🧹 CLEAN EMPTY DELIVERY BRANCHES (SAFE)
    // =====================================================
    const cleanEmptyDeliveries = async (uid) => {
      if (!uid) return;
      const ref = database.ref(`deliveries/${uid}`);
      const snap = await ref.once('value');
      if (!snap.exists()) return;
      const val = snap.val();
      const remaining = Object.values(val).filter(v => v !== null && typeof v === 'object');
      if (remaining.length === 0) {
        await ref.remove();
        console.log(`🧹 Removed empty deliveries branch for: ${uid}`);
      }
    };

    await Promise.all([
      cleanEmptyDeliveries(data.buyerId),
      cleanEmptyDeliveries(data.ownerId),
      cleanEmptyDeliveries(data.driverId),
    ]);

    // =====================================================
    // 🕓 TIMELINE EVENT
    // =====================================================
    const timeLabel = new Date(time).toLocaleString();
    const timelineMsg = `🏁 Admin confirmed delivery of "${data.product || 'item'}" at ${timeLabel}.`;

    if (typeof pushTimeline === 'function') {
      pushTimeline('admin', transactionId, timelineMsg);
      if (data.buyerId) pushTimeline(data.buyerId, transactionId, timelineMsg);
      if (data.ownerId) pushTimeline(data.ownerId, transactionId, timelineMsg);
      if (data.driverId) pushTimeline(data.driverId, transactionId, timelineMsg);
    }

    // =====================================================
    // 🔔 NOTIFICATIONS
    // =====================================================
    if (typeof pushToast === 'function') {
      pushToast(data.driverId, `✅ Delivery for ${data.product || ''} confirmed by admin.`);
      pushToast(data.ownerId, `📦 Your item ${data.product || ''} was successfully delivered and confirmed.`);
      pushToast(data.buyerId, `🎉 Your order ${data.product || ''} is now officially completed!`);
    }

    // =====================================================
    // 📰 ADMIN ACTIVITY LOG
    // =====================================================
    await database.ref('adminActivity').push({
      type: 'deliveryConfirmed',
      message: `🏁 Admin confirmed delivery of "${data.product || 'item'}" for ${data.buyerName || 'buyer'} by ${finalized.driverName}.`,
      transactionId,
      product: data.product || 'Unknown Item',
      buyer: data.buyerName || 'Unknown Buyer',
      seller: data.ownerName || 'Unknown Seller',
      driver: finalized.driverName,
      timestamp: time,
      adminId
    });

    // =====================================================
    // ✅ UI REFRESH
    // =====================================================
    Swal.fire('Confirmed!', 'Delivery confirmed and moved to all histories.', 'success');

    if (typeof loadAdminHistoryList === 'function') loadAdminHistoryList();
    if (typeof loadDeliveries === 'function') loadDeliveries();
    if (typeof loadOnProcess === 'function') loadOnProcess();
    if (typeof loadHistory === 'function') loadHistory();
    if (typeof loadActivityFeed === 'function') loadActivityFeed(true);

  } catch (err) {
    console.error('Admin confirm delivery error:', err);
    Swal.fire('Error', err.message || 'An error occurred while confirming delivery.', 'error');
  }
}

// =========================================================
// 📰 ADMIN ACTIVITY FEED (Enhanced Version)
// ✅ Shows last 3 days
// ✅ Auto-prunes logs >7 days
// ✅ Infinite scroll + real-time
// ✅ Grouped by day + "x minutes ago"
// =========================================================

let activityListening = false;
let allActivityItems = [];
let loadedCount = 0;
const LOAD_BATCH_SIZE = 15;
const dateGroups = {};

async function loadActivityFeed() {
  const list = document.getElementById("recentActivityList");
  if (!list) return;
  list.innerHTML = `<div class="loading">Loading recent activities...</div>`;

  const now = Date.now();
  const threeDaysAgo = now - (3 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = now - (7 * 24 * 60 * 60 * 1000);

  // 🧹 1️⃣ Auto-Prune older than 7 days
  try {
    const oldSnap = await database
      .ref("adminActivity")
      .orderByChild("timestamp")
      .endAt(sevenDaysAgo)
      .once("value");

    if (oldSnap.exists()) {
      const cleanup = {};
      oldSnap.forEach((child) => (cleanup[`adminActivity/${child.key}`] = null));
      await database.ref().update(cleanup);
      console.log(`🧹 Pruned ${Object.keys(cleanup).length} old logs (>7d).`);
    }
  } catch (e) {
    console.warn("⚠️ Auto-prune failed:", e.message);
  }

  // 🧾 2️⃣ Fetch recent (3 days) logs
  const ref = database
    .ref("adminActivity")
    .orderByChild("timestamp")
    .startAt(threeDaysAgo);
  const snap = await ref.once("value");

  list.innerHTML = "";
  allActivityItems = [];
  if (!snap.exists()) {
    list.innerHTML = `<div class="empty-state">No recent activities.</div>`;
    return;
  }

  snap.forEach((child) =>
    allActivityItems.unshift({ id: child.key, ...child.val() })
  );
  loadedCount = 0;
  renderNextBatch(list);

  // 🔄 3️⃣ Live listener for new activity
  if (!activityListening) {
    const liveRef = database
      .ref("adminActivity")
      .orderByChild("timestamp")
      .startAt(threeDaysAgo);
    liveRef.on("child_added", (snap) => {
      const item = snap.val();
      if (!item || item.timestamp < threeDaysAgo) return;
      prependActivity(list, { id: snap.key, ...item });
    });
    activityListening = true;
  }

  // ♾️ 4️⃣ Infinite scroll
  list.onscroll = () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 10) {
      renderNextBatch(list);
    }
  };

  // ⏱️ 5️⃣ Auto-update "x minutes ago" labels every 60s
  setInterval(() => updateTimeAgoLabels(list), 60000);
}

// =========================================================
// 🔄 Infinite Scroll Renderer
// =========================================================
function renderNextBatch(list) {
  const nextItems = allActivityItems.slice(loadedCount, loadedCount + LOAD_BATCH_SIZE);
  if (nextItems.length === 0) return;
  renderGroupedActivities(list, nextItems);
  loadedCount += nextItems.length;
}

// =========================================================
// 🧩 Grouped Renderer
// =========================================================
function renderGroupedActivities(list, activities) {
  const sorted = activities.sort((a, b) => b.timestamp - a.timestamp);
  sorted.forEach((item) => {
    const groupLabel = getDateGroupLabel(item.timestamp);
    let groupEl = dateGroups[groupLabel];
    if (!groupEl) {
      groupEl = document.createElement("div");
      groupEl.className = "activity-group";
      groupEl.innerHTML = `<h3 class="activity-date">${groupLabel}</h3>`;
      dateGroups[groupLabel] = groupEl;
      list.appendChild(groupEl);
    }
    const el = createActivityElement(item);
    groupEl.appendChild(el);
  });
}

// =========================================================
// ➕ Prepend Real-Time Entry
// =========================================================
function prependActivity(list, item) {
  const groupLabel = getDateGroupLabel(item.timestamp);
  let groupEl = dateGroups[groupLabel];
  if (!groupEl) {
    groupEl = document.createElement("div");
    groupEl.className = "activity-group";
    groupEl.innerHTML = `<h3 class="activity-date">${groupLabel}</h3>`;
    list.prepend(groupEl);
    dateGroups[groupLabel] = groupEl;
  }
  const el = createActivityElement(item);
  groupEl.prepend(el);
  el.style.opacity = 0;
  setTimeout(() => (el.style.opacity = 1), 150);
}

// =========================================================
// 🧱 Activity Card Element
// =========================================================
function createActivityElement(item) {
  const el = document.createElement("div");
  el.className = "activity-item";
  el.dataset.timestamp = item.timestamp || Date.now();
  el.innerHTML = `
    <p><strong>${item.message || "Activity"}</strong></p>
    <small class="time-ago">${getTimeAgo(item.timestamp)}</small>
  `;
  return el;
}

// =========================================================
// ⏱️ Update all "time ago" labels
// =========================================================
function updateTimeAgoLabels(list) {
  list.querySelectorAll(".activity-item").forEach((el) => {
    const ts = Number(el.dataset.timestamp);
    const timeAgoEl = el.querySelector(".time-ago");
    if (timeAgoEl && ts) timeAgoEl.textContent = getTimeAgo(ts);
  });
}

// =========================================================
// 🕓 Relative Time ("x minutes ago")
// =========================================================
function getTimeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes > 1 ? "s" : ""} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours > 1 ? "s" : ""} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days > 1 ? "s" : ""} ago`;
}

// =========================================================
// 🗓️ Date Group Label (Today / Yesterday / 2 Days Ago)
// =========================================================
function getDateGroupLabel(ts) {
  const now = new Date();
  const date = new Date(ts);
  const diffDays = Math.floor((now - date) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays === 2) return "2 Days Ago";
  return "Earlier";
}

// =========================================================
// 🔄 AUTO-REFRESH DELIVERY STATUS FOR ALL USERS (Optimized)
// =========================================================
function setupDeliveryRealtimeListeners() {
  const userId = auth.currentUser?.uid;
  if (!userId || !database) return;

  // 🧹 Cleanup existing listeners to avoid duplicates
  if (listeners['onProcessRealtime']) listeners['onProcessRealtime'].off();
  if (listeners['historyRealtime']) listeners['historyRealtime'].off();

  // 🔹 Live listener for changes in onProcess node
  const processRef = database.ref('onProcess');
  listeners['onProcessRealtime'] = processRef;

  processRef.on('value', (snap) => {
    if (!snap.exists()) return;

    let relevant = false;
    snap.forEach(child => {
      const d = child.val();
      if ([d.ownerId, d.userId, d.driverId].includes(userId)) {
        relevant = true;
      }
    });

    if (relevant) {
      loadOnProcess?.();
      loadPendingDeliveries?.();
      loadAdminTabs?.();
    }
  });

  // 🔹 Watch user-related history updates (delivery finalization)
  const histPaths = [
    `history/${userId}`,
    `driverHistory/${userId}`,
    `adminTransactions`
  ];

  histPaths.forEach(path => {
    const ref = database.ref(path);
    listeners[`historyRealtime_${path}`] = ref;
    ref.on('child_added', (snap) => {
      const h = snap.val();
      if (h) {
        loadOnProcess?.();
        loadPendingDeliveries?.();
        if (h.status) {
          const toast = document.createElement('div');
          toast.className = 'toast-message';
          toast.innerHTML = `<strong>📦 Delivery Update:</strong> ${h.product || 'Item'} → ${h.status}`;
          document.body.appendChild(toast);
          setTimeout(() => toast.remove(), 3500);
        }
      }
    });
  });


  console.log('✅ Realtime delivery listeners active for', userId);
}
// Remove orders entries for buyer & owner when transaction is complete
async function removeOrderEntriesForTransaction(transactionId, data) {
  if (!transactionId || !data) return;
  const updates = {};
  if (data.buyerId) updates[`orders/${data.buyerId}/${transactionId}`] = null;
  if (data.ownerId) updates[`orders/${data.ownerId}/${transactionId}`] = null;
  if (Object.keys(updates).length === 0) return;
  await database.ref().update(updates);
  console.log(`🧹 Removed orders entries for transaction ${transactionId}`);
}

// ================= PICKUP HANDLER =================
function markPickedUp(id, r) {
  if (!r) return Swal.fire('Error', 'Record not found for this item.', 'error');
  if (!r.userId && !r.ownerId)
    return Swal.fire('Error', 'Cannot pick up: missing buyer/seller info.', 'error');

  if (r.type === 'delivery') {
    Swal.fire({
      title: 'Assign Rider & Set Delivery Payment',
      html: `
        <input id="sw_riderName" class="swal2-input" placeholder="Rider Name">
        <input id="sw_riderPhone" class="swal2-input" placeholder="Rider Phone">
        <input id="sw_deliveryPayment" type="number" class="swal2-input" placeholder="Delivery Payment (₱)">
      `,
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: 'Confirm',
      preConfirm: () => {
        return {
          riderName: document.getElementById('sw_riderName').value.trim(),
          riderPhone: document.getElementById('sw_riderPhone').value.trim(),
          deliveryPayment: Number(document.getElementById('sw_deliveryPayment').value) || 0
        };
      }
    }).then(result => {
      if (result.isConfirmed) {
        const data = result.value;
        const updated = {
          ...r,
          status: 'ondelivery',
          deliveryPayment: data.deliveryPayment,
          riderName: data.riderName || '',
          riderPhone: data.riderPhone || ''
        };

        database.ref('onProcess/' + id).update(updated);
        if (r.userId) {
          database.ref('deliveries/' + r.userId + '/' + id).update(updated);
          pushTimeline(r.userId, id, 'picked up');
        }
        if (r.ownerId) database.ref('deliveries/' + r.ownerId + '/' + id).update(updated);

        addActivity(`Pickup: ${r.product || 'item'} — Payment ₱${data.deliveryPayment}`);
        Swal.fire('Updated', 'Delivery marked as on-delivery with rider info and payment', 'success');
      }
    });
  } else {
    const updated = { ...r, status: 'ondelivery' };
    database.ref('onProcess/' + id).update(updated);

    if (r.userId) {
      if (r.type === 'order') database.ref('orders/' + r.userId + '/' + id).update(updated);
      if (r.type === 'delivery') database.ref('deliveries/' + r.userId + '/' + id).update(updated);
      pushTimeline(r.userId, id, 'picked up');
    }

    if (r.ownerId) database.ref('deliveries/' + r.ownerId + '/' + id).update(updated);

    addActivity(`Pickup: ${r.product || 'item'}`);
  }
}

// ================= MOVE TO HISTORY =================
function moveToHistory(id, r, status){
  if(!id || !r) return;
  const finishedAt = Date.now();
  const finalStatus = (status === 'success') ? 'delivered' : status;

  const updated = { 
    ...r, 
    status: finalStatus, 
    finishedAt,
    riderName: r.riderName || '',
    riderPhone: r.riderPhone || ''
  };

  // --- 1. Admin records ---
  if(finalStatus === 'delivered'){
    // ✅ Delivered → goes to transactions
    database.ref('transactions/'+id).set(updated).catch(()=>{});
    Swal.fire('Completed','Item successfully delivered and recorded in Transactions','success');
  } else {
    // ❌ Failed/Declined → goes to admin history
    database.ref('adminHistory/'+id).set(updated).catch(()=>{});
    Swal.fire('Recorded','Item moved to Admin History with status: '+finalStatus,'info');
  }

  // --- 2. Customer side ---
  if(r.userId){
    if(r.type === 'order') database.ref('orders/'+r.userId+'/'+id).remove().catch(()=>{});
    database.ref('deliveries/'+r.userId+'/'+id).remove().catch(()=>{});
    database.ref('history/'+r.userId+'/'+id).set(updated).catch(()=>{});
    pushTimeline(r.userId, id, finalStatus);
  }

  // --- 3. Farmer side ---
  if(r.ownerId){
    database.ref('deliveries/'+r.ownerId+'/'+id).remove().catch(()=>{});
    database.ref('history/'+r.ownerId+'/'+id).set(updated).catch(()=>{});
  }

  // --- 4. Cleanup ---
  database.ref('onProcess/'+id).remove().catch(()=>{});

  // --- 5. Activity Log ---
  addActivity(`${(finalStatus||'').toUpperCase()}: ${r.product || 'item'}`);
}
// =========================================================
// 🧾 ADMIN HISTORY / TRANSACTIONS TAB (FINAL VERSION)
// ✅ Includes Buyer, Seller, Driver info with phone numbers
// ✅ Removed "Completed At" from the card
// ✅ Clean layout & consistent totals
// =========================================================
function loadAdminHistory() {
  if (!adminHistoryList) return;
  adminHistoryList.innerHTML = '<div class="loading-state">Loading transactions...</div>';
  let count = 0;

  // --- Render a single record card ---
  function renderRecord(h, id) {
    const tid = h.transactionId || id;
    const div = document.createElement('div');
    div.className = 'orders-card';

    const price = Number(h.price) || 0;
    const qty = Number(h.qty) || 0;
    const deliveryFee = Number(h.deliveryFee) || 0;
    const deliveryPayment = Number(h.deliveryPayment) || 0;
    const total = (price * qty) + deliveryFee + deliveryPayment;

    div.innerHTML = `
      <div>
        <p><strong>Transaction ID:</strong> ${tid}</p>
        <h4 style="font-weight:bold; text-transform:uppercase;">${h.product || 'Unknown Item'}</h4>

        <p><strong>Status:</strong> ${h.status || 'N/A'}</p>
        <p><strong>Quantity:</strong> ${qty} KG</p>
        ${h.price ? `<p><strong>Price per KG:</strong> ₱${h.price}</p>` : ''}
        ${deliveryFee ? `<p><strong>Delivery Fee:</strong> ₱${deliveryFee}</p>` : ''}
        ${deliveryPayment ? `<p><strong>Delivery Payment:</strong> ₱${deliveryPayment}</p>` : ''}

        <h4><strong>Total Payment:</strong> ₱${total.toLocaleString()}</h4>
        ${h.destination ? `<p><strong>Destination:</strong> ${h.destination}</p>` : ''}

        <hr>

        <p><strong>Buyer:</strong> ${h.buyerName || 'Unknown Buyer'} 
          <span class="contact">(${h.buyerPhone || 'No Number'})</span></p>

        <p><strong>Seller:</strong> ${h.ownerName || 'Unknown Seller'} 
          <span class="contact">(${h.ownerPhone || 'No Number'})</span></p>

        <p><strong>Driver:</strong> ${h.driverName || h.riderName || 'Unassigned Driver'} 
          <span class="contact">(${h.driverPhone || h.riderPhone || 'No Number'})</span></p>

        <hr>

        ${h.failReason ? `<p style="color:red"><strong>Failed Reason:</strong> ${h.failReason}</p>` : ''}
        ${h.declineReason ? `<p style="color:red"><strong>Decline Reason:</strong> ${h.declineReason}</p>` : ''}

        <button class="round-btn timeline-btn" data-id="${id}" title="View Timeline">
          <i class="fas fa-stream"></i>
        </button>
      </div>

      <span class="status ${h.status}">
        ${statusIcons[h.status] || '⏳'} ${h.status}
      </span>
    `;

    const btn = div.querySelector('.timeline-btn');
    if (btn) btn.onclick = () => showTimelineModal(h);

    adminHistoryList.appendChild(div);
    count++;
  }

  // --- Search filter ---
  const searchInput = document.getElementById('adminSearchId');
  const filter = searchInput ? searchInput.value.toLowerCase() : '';

  // --- Clear previous listeners ---
  if (listeners['transactions']) listeners['transactions'].off();
  if (listeners['adminHistory']) listeners['adminHistory'].off();

  // --- Combine both data sources (transactions + adminHistory) ---
  const txRef = database.ref('transactions');
  const histRef = database.ref('adminHistory');

  const allRecords = {};

  const renderAll = () => {
    adminHistoryList.innerHTML = '';
    const keys = Object.keys(allRecords).reverse();
    if (keys.length === 0) {
      adminHistoryList.innerHTML = `<div class="empty-state">No transactions found.</div>`;
      if (adminHistoryCountEl) adminHistoryCountEl.textContent = '0 (empty)';
      updateCartCounts();
      return;
    }

    keys.forEach(id => {
      const h = allRecords[id];
      const tid = h.transactionId || id;
      if (filter && !tid.toLowerCase().includes(filter)) return;
      renderRecord(h, id);
    });

    if (adminHistoryCountEl)
      adminHistoryCountEl.textContent = count > 0 ? count : '0 (empty)';
    updateCartCounts();
  };

  // --- Load both refs ---
  txRef.on('value', snap => {
    if (snap.exists()) {
      snap.forEach(child => {
        allRecords[child.key] = child.val();
      });
    }
    renderAll();
  });

  histRef.on('value', snap => {
    if (snap.exists()) {
      snap.forEach(child => {
        allRecords[child.key] = child.val();
      });
    }
    renderAll();
  });

  // --- Re-run filter when typing ---
  if (searchInput && !searchInput.hasListener) {
    searchInput.hasListener = true;
    searchInput.addEventListener('input', () => loadAdminHistory());
  }
}

// ======================================================
// ⚠️ ADMIN: LOAD REPORTS DASHBOARD (with credit deduction + cleanup)
// ======================================================
function loadReports() {
  if (!reportsList) return;
  reportsList.innerHTML = '';

  const ref = database.ref('reports');
  if (listeners['reports']) listeners['reports'].off();
  listeners['reports'] = ref;

  const creditCache = {};

  async function getCredit(uid) {
    if (!uid) return 100;
    if (creditCache[uid] !== undefined) return creditCache[uid];
    try {
      const snap = await database.ref(`users/${uid}/creditScore`).once('value');
      let score = snap.exists() ? Number(snap.val()) : 100;
      if (isNaN(score)) score = 100;
      creditCache[uid] = score;
      return score;
    } catch {
      return 100;
    }
  }

  const scoreColor = s => (s >= 80 ? 'green' : s >= 50 ? 'yellow' : 'red');

  ref.on('value', async snap => {
    reportsList.innerHTML = '';
    let count = 0;

    if (!snap.exists()) {
      reportsList.innerHTML = `<div class="empty-state">No reports found.</div>`;
      updateReportCounter(0);
      return;
    }

    const reports = [];
    snap.forEach(child => reports.push({ id: child.key, ...child.val() }));

    for (const r of reports.reverse()) {
      if (r.status !== 'pending') continue;
      count++;

      const reportId = r.id;
      const reportedId = r.reportedId || '';
      const reporterId = r.reporter || '';
      const stockId = r.stockId || '';

      // Fetch users and item in parallel
      const [reportedSnap, reporterSnap, stockSnap, pendingSnap] = await Promise.all([
        reportedId ? database.ref(`users/${reportedId}`).once('value') : Promise.resolve(null),
        reporterId ? database.ref(`users/${reporterId}`).once('value') : Promise.resolve(null),
        stockId ? database.ref(`stocks/${stockId}`).once('value') : Promise.resolve(null),
        stockId ? database.ref(`pendingStock/${stockId}`).once('value') : Promise.resolve(null)
      ]);

      const reportedUser = reportedSnap?.val() || {};
      const reporterUser = reporterSnap?.val() || {};
      const product = stockSnap?.val() || pendingSnap?.val() || {};

      const reportedScore = await getCredit(reportedId);
      const reporterScore = await getCredit(reporterId);
      const reportedColor = scoreColor(reportedScore);
      const reporterColor = scoreColor(reporterScore);
      const time = r.timestamp ? new Date(r.timestamp).toLocaleString() : 'Unknown time';

      const div = document.createElement('div');
      div.className = 'orders-card light-card report-card';

      div.innerHTML = `
        <div>
          <h4 style="font-weight:bold;">🚨 Report #${reportId}</h4>
          <p><strong>Reason:</strong> ${r.reason || 'No reason provided'}</p>
          <p><strong>Status:</strong> <span class="status pending">⏳ Pending</span></p>
          <p><strong>Time:</strong> ${time}</p>
          <hr>

          <h4>👤 Reported User</h4>
          <p><strong>Name:</strong> ${reportedUser.name || r.reportedName || reportedId}</p>
          <p><strong>Role:</strong> ${reportedUser.role || 'Unknown'}</p>
          <p><strong>Address:</strong> ${reportedUser.address || 'No address'}</p>
          <p><strong>Credit Score:</strong> 
            <span class="credit-score ${reportedColor}">⭐ ${reportedScore}</span>
            ${reportedUser.status === 'blacklisted' ? '<span class="text-red-500"> (Blacklisted)</span>' : ''}
          </p>
          <hr>

          <h4>📨 Reporter</h4>
          <p><strong>Name:</strong> ${reporterUser.name || reporterId}</p>
          <p><strong>Role:</strong> ${reporterUser.role || 'Unknown'}</p>
          <p><strong>Credit Score:</strong> 
            <span class="credit-score ${reporterColor}">⭐ ${reporterScore}</span>
          </p>
          <hr>

          ${
            product.product
              ? `
              <h4>📦 Reported Item</h4>
              <p><strong>Product:</strong> ${product.product}</p>
              <p><strong>Qty:</strong> ${product.qty || 0} KG</p>
              <p><strong>Price:</strong> ₱${product.price || 0}</p>
              <p><strong>Seller:</strong> ${product.ownerName || 'N/A'}</p>
              <p><a href="#" class="view-item-link" data-stockid="${stockId}" style="color:#007bff; text-decoration:underline;">🔗 View Item</a></p>
              `
              : `<p><i>No linked item found.</i></p>`
          }
        </div>

        <div class="card-actions">
          <button class="round-btn admin-approve" title="Approve"><i class="fas fa-check"></i></button>
          <button class="round-btn admin-decline" title="Decline"><i class="fas fa-times"></i></button>
        </div>
      `;

      // === ✅ APPROVE BUTTON (credit deduction + cleanup only) ===
      div.querySelector('.admin-approve').onclick = async () => {
        const confirm = await Swal.fire({
          title: 'Approve this report?',
          text: `This will deduct 20 credit score from ${reportedUser.name || reportedId}.`,
          icon: 'warning',
          showCancelButton: true,
          confirmButtonText: 'Yes, approve'
        });
        if (!confirm.isConfirmed) return;

        try {
          const userRef = database.ref(`users/${reportedId}`);
          const userSnap = await userRef.once('value');
          if (!userSnap.exists()) {
            Swal.fire('Error', 'Reported user not found.', 'error');
            return;
          }

          const reportSnap = await database.ref(`reports/${reportId}`).once('value');
          if (reportSnap.val()?.status !== 'pending') {
            Swal.fire('Notice', 'This report has already been reviewed.', 'info');
            return;
          }

          const user = userSnap.val();
          let newScore = Math.max((user.creditScore || 100) - 20, 0);
          let newStatus = user.status;
          if (newScore <= 0) newStatus = 'blacklisted';

          await userRef.update({ creditScore: newScore, status: newStatus });
          await database.ref(`reports/${reportId}`).remove(); // 🧹 cleanup after approval

          addActivity(`⚠️ Report approved. ${reportedId} lost 20 credits.`);
          Swal.fire('Approved', `${reportedUser.name || reportedId} lost 20 credits.`, 'success');
          div.remove();
        } catch (err) {
          Swal.fire('Error', err.message, 'error');
        }
      };

      // === DECLINE BUTTON ===
      div.querySelector('.admin-decline').onclick = async () => {
        const confirm = await Swal.fire({
          title: 'Decline this report?',
          icon: 'question',
          showCancelButton: true,
          confirmButtonText: 'Decline'
        });
        if (!confirm.isConfirmed) return;

        try {
          await database.ref(`reports/${reportId}`).remove(); // 🧹 cleanup after decline
          addActivity(`❌ Report ${reportId} declined by admin.`);
          Swal.fire('Declined', 'Report removed from list.', 'info');
          div.remove();
        } catch (err) {
          Swal.fire('Error', err.message, 'error');
        }
      };

      // === VIEW ITEM LINK ===
      const link = div.querySelector('.view-item-link');
      if (link) {
        link.addEventListener('click', async e => {
          e.preventDefault();
          const sid = e.target.dataset.stockid;
          if (!sid) return Swal.fire('No link', 'Missing stock reference.', 'info');

          const snap = await database.ref(`stocks/${sid}`).once('value');
          if (!snap.exists()) {
            Swal.fire('Item Not Found', 'The item may have been removed or sold out.', 'info');
            return;
          }

          const item = snap.val();
          Swal.fire({
            title: `${item.product}`,
            html: `
              <p><strong>Price:</strong> ₱${item.price}/kg</p>
              <p><strong>Quantity:</strong> ${item.qty} kg</p>
              <p><strong>Seller:</strong> ${item.ownerName}</p>
              <p><strong>Address:</strong> ${item.ownerAddress || 'N/A'}</p>
            `,
            icon: 'info'
          });
        });
      }

      reportsList.appendChild(div);
    }

    updateReportCounter(count);
    updateCartCounts();
  });
}

// 🔹 Helper functions
function updateReportCounter(count) {
  const adminReportsCountEl = document.getElementById('adminReportsCount');
  if (adminReportsCountEl) {
    adminReportsCountEl.textContent = count > 0 ? count : '0 (empty)';
  }
}

function unblockUser(uid) {
  if (!uid) {
    Swal.fire('Error', 'Missing user ID.', 'error');
    return;
  }

  Swal.fire({
    title: 'Unblock this user?',
    text: 'This will restore their credit score to 100 and clear the block reason.',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: 'Yes, unblock'
  }).then(async (result) => {
    if (!result.isConfirmed) return;

    try {
      // ✅ Reset credit, status, and remove block reason
      await database.ref('users/' + uid).update({
        creditScore: 100,
        status: 'approved',
        blockReason: null, // clear or remove reason field
      });

      // 🧹 Optional: remove from a "blacklist" node if you have one
      await database.ref('blacklist/' + uid).remove().catch(() => {});

      addActivity(`✅ User ${uid} unblocked by admin.`);
      Swal.fire('Unblocked', 'User has been restored and credit reset to 100.', 'success');
    } catch (err) {
      Swal.fire('Error', err.message || 'Unable to unblock user.', 'error');
    }
  });
}



// ===== Account Management =====
function loadAccounts() {
  if (!adminPendingList || !adminApprovedList || !adminBlackList) return;

  adminPendingList.innerHTML = adminApprovedList.innerHTML = adminBlackList.innerHTML = '';
  const ref = database.ref('users');
  if (listeners['users']) listeners['users'].off();
  listeners['users'] = ref;

  ref.on('value', snap => {
    adminPendingList.innerHTML = adminApprovedList.innerHTML = adminBlackList.innerHTML = '';

    let hasPending = false; // ✅ Track if there are any pending users

    snap.forEach(child => {
      const u = child.val();
      const uid = child.key;

      const card = document.createElement('div');
      card.className = 'orders-card';

      // 🔹 Main info block
      let html = `
        <div style="flex:1">
          <h4>${u.name || u.email}</h4>
          <p>${u.email}</p>
          <p>Role: <strong>${u.role}</strong></p>
          <p>Status: <strong>${u.status}</strong></p>
      `;

      // ✅ Show "Registration Reason" only if status === 'pending'
      if (u.status === 'pending' && u.reason) {
        html += `
          <div style="
            margin-top:6px;
            background:#f8f9fa;
            padding:8px 10px;
            border-left:4px solid #0f9d58;
            border-radius:6px;
          ">
            <strong>Registration Reason:</strong><br>
            <span style="font-style:italic;">${u.reason}</span>
          </div>
        `;
      }

      // 🔹 Add decline or block reasons if present
      if (u.declineReason) {
        html += `<p style="color:#b94a48; margin-top:6px;"><strong>Decline Reason:</strong> ${u.declineReason}</p>`;
      }
      if (u.blockReason) {
        html += `<p style="color:#b94a48; margin-top:6px;"><strong>Block Reason:</strong> ${u.blockReason}</p>`;
      }

      html += `</div>`;
      card.innerHTML = html;

      // Controls container
      const controls = document.createElement('div');
      controls.className = 'card-actions';

      // Role selector
      const sel = document.createElement('select');
      ['customer', 'farmer', 'wholesaler', 'driver' , 'admin'].forEach(r => {
        const o = document.createElement('option');
        o.value = r;
        o.textContent = r;
        if (u.role === r) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        database.ref('users/' + uid).update({ role: sel.value });
        Swal.fire('Updated', 'Role changed', 'success');
      });
      controls.appendChild(sel);

      // Buttons based on status
      if (u.status === 'pending') {
        hasPending = true; // ✅ Found at least one pending user

        const approveBtn = document.createElement('button');
        approveBtn.textContent = 'Approve';
        approveBtn.className = 'admin-approve';
        approveBtn.addEventListener('click', () => {
          database.ref('users/' + uid).update({
            status: 'approved',
            approvedAt: Date.now()
          });
          Swal.fire('Approved', 'User approved', 'success');
        });

        const declineBtn = document.createElement('button');
        declineBtn.textContent = 'Decline';
        declineBtn.className = 'admin-decline';
        declineBtn.addEventListener('click', () => {
          Swal.fire({
            title: 'Reason for Decline',
            input: 'text',
            inputPlaceholder: 'Enter reason (e.g. Fake account, Incomplete details)',
            showCancelButton: true,
            confirmButtonText: 'Submit'
          }).then(res => {
            if (!res.isConfirmed) return;
            const reason = res.value || 'No reason provided';
            database.ref('users/' + uid).update({
              status: 'declined',
              declineReason: reason,
              declinedAt: Date.now()
            });
            Swal.fire('Declined', 'User declined. Reason: ' + reason, 'info');
          });
        });

        controls.appendChild(approveBtn);
        controls.appendChild(declineBtn);
      } else if (u.status === 'approved') {
        const blockBtn = document.createElement('button');
        blockBtn.textContent = 'Block';
        blockBtn.className = 'admin-block';
        blockBtn.addEventListener('click', () => {
          Swal.fire({
            title: 'Reason for Blocking',
            input: 'text',
            inputPlaceholder: 'Enter reason (e.g. Abusive behavior)',
            showCancelButton: true,
            confirmButtonText: 'Block'
          }).then(res => {
            if (!res.isConfirmed) return;
            const reason = res.value || 'No reason provided';
            database.ref('users/' + uid).update({
              status: 'blacklisted',
              blockReason: reason,
              blockedAt: Date.now()
            });
            Swal.fire('Blocked', 'User has been blacklisted. Reason: ' + reason, 'success');
          });
        });
        controls.appendChild(blockBtn);
      } else {
        const unblockBtn = document.createElement('button');
        unblockBtn.textContent = 'Unblock';
        unblockBtn.className = 'admin-success';
        unblockBtn.addEventListener('click', () => {
          database.ref('users/' + uid).update({
            status: 'approved',
            unblockedAt: Date.now()
          });
          Swal.fire('Unblocked', 'User approved again', 'success');
        });
        controls.appendChild(unblockBtn);
      }

      card.appendChild(controls);

      // Sort into correct list
      if (u.status === 'pending') adminPendingList.appendChild(card);
      else if (u.status === 'approved') adminApprovedList.appendChild(card);
      else adminBlackList.appendChild(card);
    });

    // ✅ Show "no pending" message if empty
    if (!hasPending) {
      adminPendingList.innerHTML = `<div class="empty-state">No pending accounts to review.</div>`;
    }
  });
}

// ===== Profile =====
function loadProfile(uid) {
  if (!uid) return;
  const ref = database.ref('users/' + uid);

  if (listeners['profile_' + uid]) listeners['profile_' + uid].off();
  listeners['profile_' + uid] = ref;

  ref.on('value', snap => {
    const u = snap.val() || {};

    
    if (profileNameDisplay) profileNameDisplay.textContent = u.name || '';
    if (profileEmailDisplay) profileEmailDisplay.textContent = u.email || (auth.currentUser && auth.currentUser.email) || '';
    if (profilePhoneDisplay) profilePhoneDisplay.textContent = u.phone || '';
    if (profileAddressDisplay) profileAddressDisplay.textContent = u.address || '';
    if (profileRoleDisplay) profileRoleDisplay.textContent = u.role || 'buyer';

    // 🔹 Credit Score directly from Firebase
    if (profileCreditScoreDisplay) {
      if (u.creditScore !== undefined && u.creditScore !== null) {
        profileCreditScoreDisplay.textContent = u.creditScore;
      } else {
        profileCreditScoreDisplay.textContent = 'N/A'; // or '0' if you want default
      }
    }
  });
}
// ================= RECENT ACTIVITIES FEED (ADMIN TRANSACTIONS) =================

// 🕒 Utility: format how long ago
function timeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (seconds < 60) return `${seconds} second${seconds !== 1 ? 's' : ''} ago`;
  if (minutes < 60) return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`;
  if (hours < 24) return `${hours} hour${hours !== 1 ? 's' : ''} ago`;
  return `${days} day${days !== 1 ? 's' : ''} ago`;
}

function loadRecentActivities() {
  const list = document.getElementById('activityList');
  if (!list) return;
  list.innerHTML = '<div class="loading">Loading recent activities...</div>';

  const items = [];
  const uid = auth.currentUser?.uid;

  // Helper to process entries
  function addEntry(tx, source = 'system') {
    if (!tx) return;
    const isSuccess =
      (tx.status && ['success', 'delivered', 'completed', 'done'].includes(tx.status.toLowerCase())) ||
      tx.finishedAt || tx.deliveredAt || tx.completedAt;

    if (!isSuccess) return;

    const username = tx.buyerName || tx.userName || tx.customerName || tx.sellerName || 'User';
    const product = tx.product || tx.item || 'Item';
    const type =
      (tx.type && tx.type.toLowerCase().includes('buy')) ||
      (tx.category && tx.category.toLowerCase().includes('purchase'))
        ? 'bought'
        : (tx.type === 'delivery' ? 'delivered' : 'transaction');

    items.push({
      message: `${username} successfully ${type} ${product}`,
      timestamp: tx.finishedAt || tx.deliveredAt || tx.completedAt || tx.timestamp || Date.now(),
      source
    });
  }

  // 🟢 Listen to adminHistory
  const adminRef = database.ref('adminHistory').limitToLast(50);
  if (listeners['activities_admin']) listeners['activities_admin'].off();
  listeners['activities_admin'] = adminRef;
  adminRef.on('value', snap => {
    snap.forEach(child => addEntry(child.val(), 'adminHistory'));
    renderActivities();
  });

  // 🟢 Listen to user’s personal history
  if (uid) {
    const userRef = database.ref('history/' + uid).limitToLast(50);
    if (listeners['activities_user']) listeners['activities_user'].off();
    listeners['activities_user'] = userRef;
    userRef.on('value', snap => {
      snap.forEach(child => addEntry(child.val(), 'userHistory'));
      renderActivities();
    });
  }

  // 🟢 Listen to global transactions (successful ones)
  const txRef = database.ref('transactions').limitToLast(50);
  if (listeners['activities_tx']) listeners['activities_tx'].off();
  listeners['activities_tx'] = txRef;
  txRef.on('value', snap => {
    snap.forEach(child => addEntry(child.val(), 'transactions'));
    renderActivities();
  });

  // 🔄 Render list
  function renderActivities() {
    if (items.length === 0) {
      list.innerHTML = `<div class="empty-state">No recent activities yet.</div>`;
      return;
    }

    const unique = [];
    const seen = new Set();
    for (const a of items) {
      const key = `${a.message}-${a.timestamp}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(a);
      }
    }

    unique.sort((a, b) => b.timestamp - a.timestamp);
    list.innerHTML = unique
      .map(a => `
        <div class="activity-item">
          <p>${a.message}</p>
          <small>${timeAgo(a.timestamp)}</small>
        </div>
      `)
      .join('');

    startInfiniteScroll(list);
  }
}

// ♻️ Infinite scroll loop with fade + seamless looping
function startInfiniteScroll(container) {
  if (!container) return;
  container.style.overflow = "hidden"; // disable manual scroll
  container.style.position = "relative";

  // Create top/bottom fade overlay if not exists
  if (!container.querySelector(".fade-overlay-top")) {
    const fadeTop = document.createElement("div");
    fadeTop.className = "fade-overlay-top";
    const fadeBottom = document.createElement("div");
    fadeBottom.className = "fade-overlay-bottom";
    Object.assign(fadeTop.style, {
      position: "absolute",
      top: 0,
      left: 0,
      width: "100%",
      height: "30px",
      background: "linear-gradient(to bottom, var(--bg), transparent)",
      pointerEvents: "none",
      zIndex: 2
    });
    Object.assign(fadeBottom.style, {
      position: "absolute",
      bottom: 0,
      left: 0,
      width: "100%",
      height: "30px",
      background: "linear-gradient(to top, var(--bg), transparent)",
      pointerEvents: "none",
      zIndex: 2
    });
    container.appendChild(fadeTop);
    container.appendChild(fadeBottom);
  }

  let scrollPos = 0;
  const speed = 0.4; // adjust smoothness
  let fading = false;

  function scrollStep() {
    const maxScroll = container.scrollHeight - container.clientHeight;
    if (maxScroll > 0) {
      scrollPos += speed;
      if (scrollPos >= maxScroll) {
        // fade-out, reset, fade-in loop
        if (!fading) {
          fading = true;
          container.style.transition = "opacity 0.8s ease";
          container.style.opacity = 0.3;
          setTimeout(() => {
            scrollPos = 0;
            container.scrollTop = 0;
            container.style.opacity = 1;
            fading = false;
          }, 800);
        }
      }
      container.scrollTop = scrollPos;
    }
    requestAnimationFrame(scrollStep);
  }

  requestAnimationFrame(scrollStep);
}


// 🟢 Auto-start when user logs in
function initActivityFeedAuto() {
  const list = document.getElementById('activityList');
  if (list) {
    loadRecentActivities();
  }
}
// === Auto-scroll Activity Log and Modal Handling ===
function initActivityLogFeatures() {
  const activityList = document.getElementById('activityList');
  const activityModal = document.getElementById('activityModal');
  const detailText = document.getElementById('activityDetailText');
  const closeBtn = document.getElementById('closeActivityModal');

  // ✅ Auto-scroll to bottom (newest logs)
  function scrollToLatest() {
    if (activityList) {
      activityList.scrollTop = activityList.scrollHeight;
    }
  }

  // Run once when page loads
  scrollToLatest();

  // Optional: Re-scroll automatically if new log item added
  const observer = new MutationObserver(scrollToLatest);
  if (activityList) observer.observe(activityList, { childList: true });

  // ✅ Click any log item to show modal
  if (activityList) {
    activityList.addEventListener('click', e => {
      const item = e.target.closest('.activity-log-item');
      if (!item) return;
      const detail = item.dataset.detail || item.querySelector('strong')?.innerText || 'No details available.';
      detailText.textContent = detail;
      activityModal.classList.remove('hidden');
      activityModal.classList.add('show');
    });
  }

  // ✅ Close modal
  if (closeBtn) closeBtn.onclick = () => {
    activityModal.classList.remove('show');
    setTimeout(() => activityModal.classList.add('hidden'), 200);
  };

  // ✅ Close modal when clicking outside
  activityModal.addEventListener('click', e => {
    if (e.target === activityModal) {
      activityModal.classList.remove('show');
      setTimeout(() => activityModal.classList.add('hidden'), 200);
    }
  });
}

// Initialize when DOM ready
document.addEventListener('DOMContentLoaded', initActivityLogFeatures);

// ===== Delivery actions (user) =====
function markDeliveryReceived(uid, id, r){
  Swal.fire({
    title: 'Confirm received?',
    text: 'Mark this delivery as received and move to your history.',
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: 'Yes, received'
  }).then(res=>{
    if(!res.isConfirmed) return;
    const updated = {...r, status:'success', receivedAt: Date.now()};
    if(uid){
      database.ref('history/'+uid+'/'+id).set(updated);
      pushTimeline(uid, id, 'received'); // 👈
    }
    database.ref('adminHistory/'+id).set(updated);
    if(uid) database.ref('deliveries/'+uid+'/'+id).remove();
    database.ref('onProcess/'+id).remove();
    Swal.fire('Done','Marked as received','success');
    addActivity(`Received: ${r.product||''}`);
  });
}

function markDeliveryCanceled(uid, id, r){
  Swal.fire({
    title: 'Cancel delivery?',
    text: 'This will mark the delivery as canceled.',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: 'Yes, cancel'
  }).then(res=>{
    if(!res.isConfirmed) return;
    const updated = {...r, status:'canceled', canceledAt: Date.now()};
    if(uid){
      database.ref('history/'+uid+'/'+id).set(updated);
      pushTimeline(uid, id, 'canceled'); // 👈
    }
    database.ref('adminHistory/'+id).set(updated);
    if(uid) database.ref('deliveries/'+uid+'/'+id).remove();
    database.ref('onProcess/'+id).remove();
    Swal.fire('Canceled','Delivery marked as canceled','info');
    addActivity(`Canceled: ${r.product||''}`);
  });
}


// ===== Cleanup =====
window.addEventListener('beforeunload', ()=> {
  Object.keys(listeners).forEach(k => { try{ listeners[k].off(); } catch(e){} });
});

// ===== ✅ Accurate Badge Counts =====
function updateCartCounts() {
  try {
    const countVisibleItems = (selector) => {
      const items = document.querySelectorAll(`${selector} > *`);
      if (!items.length) return 0;
      // Count only cards, not .empty-state or .loading-state
      let count = 0;
      items.forEach(el => {
        if (!el.classList.contains('empty-state') && !el.classList.contains('loading-state')) {
          count++;
        }
      });
      return count;
    };

    const setBadge = (el, count) => {
      if (!el) return;
      el.textContent = count > 0 ? count : '';
      el.style.display = count > 0 ? 'inline-flex' : 'none';
    };

    // 🔢 Update counts safely
    setBadge(ordersCountEl, countVisibleItems('#ordersList'));
    setBadge(deliveriesCountEl, countVisibleItems('#deliveriesList'));
    setBadge(historyCountEl, countVisibleItems('#historyList'));
    setBadge(adminPendingCountEl, countVisibleItems('#pendingAdminList'));
    setBadge(adminOnProcessCountEl, countVisibleItems('#onProcessAdminList'));
    setBadge(adminHistoryCountEl, countVisibleItems('#adminHistoryList'));

  } catch (e) {
    console.error('updateCartCounts error:', e);
  }
}

// =========================================================
// 🧭 ACTIVITY LOG HELPERS (Notifications & Timeline)
// =========================================================

// 🔹 Logs messages for any user (buyer, farmer, driver, etc.)
function pushTimeline(userId, transactionId, message) {
  if (!userId) return;

  const ref = database.ref('userTimeline/' + userId).push();
  const data = {
    transactionId: transactionId || 'N/A',
    message: message || '',
    timestamp: Date.now(),
    date: new Date().toLocaleString()
  };

  ref.set(data).catch(err => console.error('pushTimeline error:', err));
}

// 🔹 Logs admin-wide system activity
function addActivity(logText) {
  if (!logText) return;

  const ref = database.ref('adminActivity').push();
  const data = {
    activity: logText,
    actor: auth.currentUser?.uid || 'system',
    actorName: auth.currentUser?.displayName || 'Admin',
    timestamp: Date.now(),
    date: new Date().toLocaleString()
  };

  ref.set(data).catch(err => console.error('addActivity error:', err));
}

// =========================================================
// 🧭 LOAD ADMIN ACTIVITY (Interactive + Auto-Trim + Newest First)
// =========================================================
function loadAdminActivity() {
  const logContainer = document.getElementById('adminActivityLog');
  if (!logContainer) return;

  const ref = database.ref('adminActivity').orderByChild('timestamp');
  ref.on('value', snap => {
    logContainer.innerHTML = '';
    if (!snap.exists()) {
      logContainer.innerHTML = `<div class="empty-state">No recent activities yet.</div>`;
      return;
    }

    const logs = [];
    snap.forEach(child => {
      const entry = { id: child.key, ...child.val() };
      logs.push(entry);
    });

    // ✅ Sort newest first
    logs.sort((a, b) => b.timestamp - a.timestamp);

    // ✅ Auto-trim to 50 latest
    if (logs.length > 50) {
      const toRemove = logs.slice(50);
      toRemove.forEach(old => {
        database.ref('adminActivity/' + old.id).remove().catch(() => {});
      });
    }

    const latestLogs = logs.slice(0, 50);

    latestLogs.forEach(log => {
      const div = document.createElement('div');
      div.className = 'activity-log-item';
      div.innerHTML = `
        <p><strong>${log.actorName || 'Admin'}</strong>: ${log.activity}</p>
        <small>${new Date(log.timestamp).toLocaleString()}</small>
      `;

      // 🟢 Make log clickable — show details
      div.addEventListener('click', () => {
        Swal.fire({
          title: '📝 Activity Details',
          html: `
            <div style="text-align:left; font-size:14px;">
              <p><strong>Actor:</strong> ${log.actorName || 'Admin'}</p>
              <p><strong>Actor UID:</strong> ${log.actor || 'N/A'}</p>
              <p><strong>Activity:</strong><br>${log.activity || 'No details'}</p>
              ${log.transactionId ? `<p><strong>Transaction ID:</strong> ${item.transactionId || id}</p>` : ''}
              <p><strong>Date & Time:</strong><br>${new Date(log.timestamp).toLocaleString()}</p>
            </div>
          `,
          confirmButtonText: 'Close',
          confirmButtonColor: '#4caf50'
        });
      });

      logContainer.appendChild(div);
    });

    // 🟢 Smooth scroll to top when new logs appear
    logContainer.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  });
}


function updateAdminCounts(){
  try {
    adminOnProcessCountEl && (adminOnProcessCountEl.textContent = document.querySelectorAll('#onProcessAdminList > :not(.empty-state)').length);
    adminHistoryCountEl && (adminHistoryCountEl.textContent = document.querySelectorAll('#adminHistoryList > :not(.empty-state)').length);
  } catch(e){}
}
attachCartVisualHandlers();
attachNavHandlers();
attachHomeTabHandlers();
attachCartTabHandlers();
attachAdminTabHandlers();
setTimeout(updateCartCounts, 500);
setInterval(updateCartCounts, 3000);

// === Dynamically create Pickup Modal (ensures it exists) ===
(function(){
    if (!document.getElementById('pickupModal')) {
        const modalHTML = `
        <div id="pickupModal" class="modal hidden">
          <div class="modal-content">
            <h3>Pickup Details</h3>
            <input type="text" id="pickupRiderName" placeholder="Rider Name">
            <input type="text" id="pickupRiderPhone" placeholder="Rider Phone">
            <button id="pickupConfirm">Confirm</button>
            <button id="pickupCancel">Cancel</button>
          </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', modalHTML);
    }
})();

// === Pickup Modal Event Handlers (reliable delegated binding) ===
let pickupTargetId = null;
document.addEventListener('click', function(e){
    const btn = e.target.closest('.pickup-btn');
    if(btn){
        pickupTargetId = btn.dataset.id;
        document.getElementById('pickupRiderName').value = '';
        document.getElementById('pickupRiderPhone').value = '';
        document.getElementById('pickupModal').style.display = 'block';
    }
});

document.addEventListener('click', function(e){
    if(e.target && e.target.id === 'pickupConfirm'){
        const name  = document.getElementById('pickupRiderName').value.trim();
        const phone = document.getElementById('pickupRiderPhone').value.trim();
        const price = document.getElementById('pickupDeliveryPrice') 
                      ? document.getElementById('pickupDeliveryPrice').value.trim() 
                      : ""; // new field for delivery price

        if (!name || !phone || !price) { 
            alert('Please enter rider name, phone, and delivery price.'); 
            return; 
        }

        const ref = database.ref(`deliveries/${pickupTargetId}`);
        ref.once('value').then(snap=>{
            const data = snap.val();
            if (data) {
                ref.update({
                    status: 'ondelivery',
                    riderName: name,
                    riderPhone: phone,
                    deliveryPrice: price,   // ✅ new field saved
                    pickupAt: Date.now()
                });
            }
        });
        document.getElementById('pickupModal').style.display = 'none';
    }

    if(e.target && e.target.id === 'pickupCancel'){
        document.getElementById('pickupModal').style.display = 'none';
    }
});



// ===== Open timeline modal and load entries =====
function openTimeline(uid, transactionId) {
  if (!timelineModal || !timelineList) return;
  timelineList.innerHTML = `<p>Loading timeline...</p>`;
  timelineModal.classList.remove("hidden");

  const ref = database.ref(`timeline/${uid}/${transactionId}`);

  ref.once("value")
    .then((snap) => {
      if (!snap.exists()) {
        timelineList.innerHTML = `<p>No timeline activity yet for this transaction.</p>`;
        return;
      }

      let html = "";
      snap.forEach((child) => {
        const t = child.val();
        const date = new Date(t.time || Date.now()).toLocaleString();
        html += `
          <p>🕒 <strong>${date}</strong> — ${t.action || "Updated"}</p>
        `;
      });

      timelineList.innerHTML = html;
    })
    .catch((err) => {
      console.error(err);
      timelineList.innerHTML = `<p style="color:red;">Error loading timeline: ${err.message}</p>`;
    });
}
if (closeTimelineBtn) {
  closeTimelineBtn.addEventListener("click", () => {
    timelineModal.classList.add("hidden");
  });
}

// ✅ APPLY + INBOX LOGIC (customer + admin view)

// --- SETUP ON LOGIN ---
auth.onAuthStateChanged(user => {
  if (!user) return;

  const uid = user.uid;
  const nameInput = document.getElementById('applyName');
  const applyNav = document.getElementById('applyNav');
  const applyFormTab = document.getElementById('applyFormTab');
  const inboxTab = document.getElementById('inboxTab');
  const applyTabBtn = document.getElementById('applyTabBtn');
  const inboxTabBtn = document.getElementById('inboxTabBtn');

  // ✅ Ensure Apply Nav always visible for both admin & customer
  if (applyNav) applyNav.classList.remove('hidden');

  // ✅ Auto-fill name
  if (nameInput) {
    database.ref('users/' + uid + '/name').once('value').then(snap => {
      nameInput.value = snap.val() || user.displayName || '';
    });
  }

  // ✅ Detect role and handle visibility
  database.ref('users/' + uid + '/role').once('value').then(roleSnap => {
    const role = roleSnap.val();

    // Admin can always view both tabs
    if (role === 'admin') {
      applyFormTab?.classList.remove('hidden');
      inboxTab?.classList.add('hidden');
      if (applyTabBtn) applyTabBtn.classList.add('active');
      if (inboxTabBtn) inboxTabBtn.classList.remove('active');
      setupTabSwitching();
      return;
    }

    // For non-admin users: check their application status
    database.ref('applications/' + uid).once('value').then(appSnap => {
      if (!appSnap.exists()) {
        // No app yet — show Apply tab
        applyFormTab?.classList.remove('hidden');
        inboxTab?.classList.add('hidden');
        applyTabBtn?.classList.add('active');
        inboxTabBtn?.classList.remove('active');
      } else {
        const app = appSnap.val();
        // If pending or approved → show inbox only
        if (app.status === 'pending' || app.status === 'approved') {
          applyFormTab?.classList.add('hidden');
          inboxTab?.classList.remove('hidden');
          inboxTabBtn?.classList.add('active');
          applyTabBtn?.classList.remove('active');
          loadInbox();
        } else {
          // If declined → show Apply form again
          applyFormTab?.classList.remove('hidden');
          inboxTab?.classList.add('hidden');
          applyTabBtn?.classList.add('active');
          inboxTabBtn?.classList.remove('active');
        }
      }
      setupTabSwitching();
    });
  });
});
window.addEventListener('load', () => {
  auth.onAuthStateChanged(user => {
    if (user) {
      database.ref('users/' + user.uid).once('value').then(snap => {
        const u = snap.val();
        if (u && u.status === 'approved') {
          currentUserRole = u.role || 'customer';
          showAppForUser(u);
        } else if (u && u.status === 'blacklisted') {
          Swal.fire('Blocked', 'Your account has been blacklisted.', 'error')
            .then(() => {
              auth.signOut();
              showSignedOut();
            });
        } else {
          auth.signOut();
          showSignedOut();
        }
      }).catch(() => showSignedOut());
    } else {
      showSignedOut();
    }
  });
});


// ✅ Handle Apply ↔ Inbox switching
function setupTabSwitching() {
  const applyTabBtn = document.getElementById('applyTabBtn');
  const inboxTabBtn = document.getElementById('inboxTabBtn');
  const applyFormTab = document.getElementById('applyFormTab');
  const inboxTab = document.getElementById('inboxTab');

  if (applyTabBtn && inboxTabBtn && applyFormTab && inboxTab) {
    applyTabBtn.onclick = () => {
      applyFormTab.classList.remove('hidden');
      inboxTab.classList.add('hidden');
      applyTabBtn.classList.add('active');
      inboxTabBtn.classList.remove('active');
    };

    inboxTabBtn.onclick = () => {
      inboxTab.classList.remove('hidden');
      applyFormTab.classList.add('hidden');
      inboxTabBtn.classList.add('active');
      applyTabBtn.classList.remove('active');
      loadInbox();
    };
  }
}


// ===========================
// ✅ APPLY AS WHOLESALER LOGIC
// ===========================
document.getElementById('applySubmitBtn')?.addEventListener('click', async () => {
  const uid = auth.currentUser?.uid;
  if (!uid) return Swal.fire('Error', 'You must be logged in first.', 'error');

  const name = document.getElementById('applyName').value.trim();
  const reason = document.getElementById('applyReason').value.trim();

  if (!reason) {
    Swal.fire('Missing Info', 'Please enter your reason or business details.', 'warning');
    return;
  }

  const confirm = await Swal.fire({
    title: 'Submit Application?',
    text: 'You are applying for a Wholesaler role (buy and sell access). Continue?',
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: 'Yes, Submit',
    cancelButtonText: 'Cancel',
  });

  if (!confirm.isConfirmed) return;

  const appRef = database.ref('applications/' + uid);

  appRef.once('value').then(snap => {
    if (snap.exists()) {
      const app = snap.val();

      if (app.status === 'pending') {
        Swal.fire('Already Submitted', 'You already have a pending application.', 'info');
        return;
      }
      if (app.status === 'approved') {
        Swal.fire('Approved', 'You are already a wholesaler.', 'success');
        return;
      }
      if (app.status === 'declined') {
        submitApplication(uid, name, reason, appRef, true);
        return;
      }
    } else {
      submitApplication(uid, name, reason, appRef, false);
    }
  }).catch(err => Swal.fire('Error', err.message, 'error'));
});


// ✅ Helper: Send Application Data to Firebase
function submitApplication(uid, name, reason, appRef, isReapply = false) {
  const appData = {
    uid,
    name,
    reason,
    status: 'pending',
    submittedAt: Date.now(),
    ...(isReapply ? { reapply: true } : {})
  };

  appRef.set(appData)
    .then(() => {
      Swal.fire(
        isReapply ? 'Reapplied!' : 'Application Sent!',
        isReapply
          ? 'Your reapplication has been sent for admin review.'
          : 'Your wholesaler application was successfully submitted.',
        'success'
      );
      document.getElementById('applyReason').value = '';
      loadInbox();
    })
    .catch(err => Swal.fire('Error', err.message, 'error'));
}


// ✅ Load Application Inbox for Current User
function loadInbox() {
  const inboxList = document.getElementById('inboxList');
  const uid = auth.currentUser?.uid;
  if (!inboxList || !uid) return;

  inboxList.innerHTML = `<div class="empty-state">Loading your application status...</div>`;

  database.ref('applications/' + uid).on('value', snap => {
    inboxList.innerHTML = '';

    if (!snap.exists()) {
      inboxList.innerHTML = `<div class="empty-state">No application found.</div>`;
      return;
    }

    const app = snap.val();
    const statusClass =
      app.status === 'approved' ? 'success' :
      app.status === 'declined' ? 'danger' : 'pending';
    const statusText =
      app.status === 'approved' ? '✅ Approved' :
      app.status === 'declined' ? '❌ Declined' : '🕒 Pending Review';

    const div = document.createElement('div');
    div.className = 'auth-panel';
    div.innerHTML = `
      <h4>${app.name || 'Your Application'}</h4>
      <p><strong>Status:</strong> <span class="status ${statusClass}">${statusText}</span></p>
      <p><strong>Reason:</strong> ${app.reason || 'N/A'}</p>
      ${
        app.status === 'declined' && app.declineReason
          ? `<p><strong>Decline Reason:</strong> ${app.declineReason}</p>`
          : ''
      }
    `;
    inboxList.appendChild(div);
  });
}
async function loadUserGameRecords(uid) {
  const ref = database.ref('gameRecords/' + uid);
  const snap = await ref.once('value');
  if (!snap.exists()) return [];

  const records = [];
  snap.forEach(r => records.push(r.val()));
  return records.sort((a, b) => b.startedAt - a.startedAt); // newest first
}



// DEVELOPED BY: ABOTKAMAY TEAM 🔰