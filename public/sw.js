// Immediately activate the service worker
self.addEventListener('install', event => {
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
    console.log('Push received:', event);

    let payload = {
        title: 'Default Title',
        message: 'Default message',
        url: '/'
    };

    if (event.data) {
        try {
            payload = event.data.json();
            console.log('Push data parsed:', payload);
        } catch (e) {
            console.error('Failed to parse push data:', e);
        }
    }

    const { title, message, url } = payload;
    const isWhatsApp = !!(payload.data && payload.data.kind === 'whatsapp');
    // Notifications sent to non-admin users carry noApprove: no Approve button
    const canApprove = !isWhatsApp && !(payload.data && String(payload.data.noApprove) === 'true');

    let actions = [];
    if (isWhatsApp) {
        actions = [
            { action: 'reply', title: 'Reply' },
            { action: 'open', title: 'Open chat' }
        ];
    } else if (canApprove) {
        actions = [{ action: 'approve', title: 'Approve', icon: '/icons/approve-icon.svg' }];
    }

    const options = {
        body: message,
        icon: '/favicon.png',
        badge: '/favicon.png',
        data: payload.data || { url: url || '/' },
        requireInteraction: true,
        vibrate: [200, 100, 200],
        actions
    };
    // Big picture preview (Android / desktop Chrome; iOS ignores it)
    if (payload.image) options.image = payload.image;
    // One notification per WhatsApp chat: a new message replaces the old one
    if (isWhatsApp && payload.data.phone) {
        options.tag = 'wa-' + String(payload.data.phone).replace(/\D/g, '').slice(-10);
        options.renotify = true;
    }

    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
    event.notification.close();

    const nData = event.notification.data || {};
    if (nData.kind === 'whatsapp') {
        // Body tap / "Open chat" open the chat; "Reply" also focuses the message box
        let target = nData.url || '/whatsapp-inbox';
        if (event.action === 'reply') target += (target.includes('?') ? '&' : '?') + 'reply=1';
        const abs = new URL(target, self.location.origin).href;
        event.waitUntil(
            clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
                const win = list.find(c => new URL(c.url).origin === self.location.origin);
                if (win && 'navigate' in win) {
                    return win.navigate(abs).then(c => (c || win).focus()).catch(() => clients.openWindow(abs));
                }
                return clients.openWindow(abs);
            })
        );
        return;
    }

    if (event.action === 'approve') {
        const urlToOpen = event.notification.data.url;
        if (!urlToOpen) {
            console.error('No URL found in notification data for approval.');
            return;
        }

        event.waitUntil(
            fetch(urlToOpen)
            .then(response => {
                if (!response.ok) {
                    return response.text().then(text => {
                        // Try to extract error message from HTML if present
                        const errorMatch = text.match(/<p>(.*?)<\/p>/);
                        throw new Error(errorMatch ? errorMatch[1] : `HTTP error! status: ${response.status}`);
                    });
                }
                return response.text();
            })
            .then(html => {
                // Check if the response contains success indicators
                const isSuccess = html.includes('Successfully Approved!') || 
                                html.includes('already been approved');
                
                if (!isSuccess) {
                    throw new Error('Approval response did not indicate success');
                }

                // Show success notification
                return self.registration.showNotification('Approval Success', {
                    body: 'The entry has been successfully approved!',
                    icon: '/favicon.png',
                    badge: '/favicon.png',
                    vibrate: [200, 100, 200]
                });
            })
            .catch(error => {
                console.error('Approval failed:', error);
                return self.registration.showNotification('Approval Failed', {
                    body: error.message || 'Failed to approve the entry. Please try again.',
                    icon: '/favicon.png',
                    badge: '/favicon.png',
                    vibrate: [200, 100, 200]
                });
            })
        );
    } else {
        const urlToOpen = event.notification.data.url;
        if (urlToOpen) {
            console.log(`Opening URL: ${urlToOpen}`);
            event.waitUntil(clients.openWindow(urlToOpen));
        } else {
            console.error('No URL found in notification data.');
            event.waitUntil(clients.openWindow('/'));
        }
    }
});

// Check if push notifications are supported
function isPushNotificationSupported() {
  return 'serviceWorker' in navigator && 
         'PushManager' in window &&
         'Notification' in window;
}

// Request notification permission
async function requestNotificationPermission() {
  if (!isPushNotificationSupported()) {
    throw new Error('Push notifications are not supported by this browser');
  }

  // Check if permission is already granted
  if (Notification.permission === 'granted') {
    return true;
  }

  // Request permission
  const permission = await Notification.requestPermission();
  return permission === 'granted';
} 