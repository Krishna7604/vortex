# filters

- `http-exception.filter.ts`: every error becomes `{ statusCode, error, message }`; unexpected errors are logged and returned as a generic 500.
