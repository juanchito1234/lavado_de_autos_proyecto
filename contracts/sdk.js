export const operations = {
  "login": {
    "method": "post",
    "path": "/auth/login"
  },
  "refresh": {
    "method": "post",
    "path": "/auth/refresh"
  },
  "logout": {
    "method": "post",
    "path": "/auth/logout"
  },
  "telegramLogin": {
    "method": "post",
    "path": "/auth/telegram"
  },
  "createTenant": {
    "method": "post",
    "path": "/tenants"
  },
  "tenant": {
    "method": "get",
    "path": "/tenants/{tenantId}"
  },
  "editTenant": {
    "method": "patch",
    "path": "/tenants/{tenantId}"
  },
  "roles": {
    "method": "get",
    "path": "/tenants/{tenantId}/roles"
  },
  "users": {
    "method": "get",
    "path": "/tenants/{tenantId}/users"
  },
  "addUser": {
    "method": "post",
    "path": "/tenants/{tenantId}/users"
  },
  "editUser": {
    "method": "patch",
    "path": "/tenants/{tenantId}/users/{userId}"
  },
  "deactivate": {
    "method": "delete",
    "path": "/tenants/{tenantId}/users/{userId}"
  },
  "consent": {
    "method": "post",
    "path": "/tenants/{tenantId}/users/{userId}/consent"
  },
  "profile": {
    "method": "get",
    "path": "/tenants/{tenantId}/me"
  },
  "correctProfile": {
    "method": "patch",
    "path": "/tenants/{tenantId}/me"
  },
  "eraseProfile": {
    "method": "delete",
    "path": "/tenants/{tenantId}/me"
  },
  "vehicles": {
    "method": "get",
    "path": "/tenants/{tenantId}/vehicles"
  },
  "addVehicle": {
    "method": "post",
    "path": "/tenants/{tenantId}/vehicles"
  },
  "catalog": {
    "method": "get",
    "path": "/tenants/{tenantId}/catalog"
  },
  "addService": {
    "method": "post",
    "path": "/tenants/{tenantId}/catalog"
  },
  "editService": {
    "method": "patch",
    "path": "/tenants/{tenantId}/catalog/{serviceId}"
  },
  "retireService": {
    "method": "delete",
    "path": "/tenants/{tenantId}/catalog/{serviceId}"
  },
  "price": {
    "method": "post",
    "path": "/tenants/{tenantId}/pricing"
  },
  "schedule": {
    "method": "get",
    "path": "/tenants/{tenantId}/schedule"
  },
  "setSchedule": {
    "method": "put",
    "path": "/tenants/{tenantId}/schedule"
  },
  "setCapacity": {
    "method": "put",
    "path": "/tenants/{tenantId}/capacity"
  },
  "availability": {
    "method": "get",
    "path": "/tenants/{tenantId}/availability"
  },
  "bookings": {
    "method": "get",
    "path": "/tenants/{tenantId}/bookings"
  },
  "createBooking": {
    "method": "post",
    "path": "/tenants/{tenantId}/bookings"
  },
  "booking": {
    "method": "get",
    "path": "/tenants/{tenantId}/bookings/{bookingId}"
  },
  "changeBooking": {
    "method": "patch",
    "path": "/tenants/{tenantId}/bookings/{bookingId}"
  },
  "pay": {
    "method": "post",
    "path": "/tenants/{tenantId}/bookings/{bookingId}/pay"
  },
  "report": {
    "method": "get",
    "path": "/tenants/{tenantId}/reports"
  },
  "audit": {
    "method": "get",
    "path": "/tenants/{tenantId}/audit"
  },
  "incidents": {
    "method": "get",
    "path": "/tenants/{tenantId}/incidents"
  },
  "incident": {
    "method": "post",
    "path": "/tenants/{tenantId}/incidents"
  },
  "recordFiling": {
    "method": "patch",
    "path": "/tenants/{tenantId}/incidents/{incidentId}"
  },
  "subscription": {
    "method": "put",
    "path": "/tenants/{tenantId}/reports/subscription"
  },
  "notify": {
    "method": "post",
    "path": "/tenants/{tenantId}/notifications"
  },
  "stripeWebhook": {
    "method": "post",
    "path": "/payments/webhook"
  }
};
