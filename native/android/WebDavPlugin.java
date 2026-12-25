package ru.stranica.reader;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Небольшой WebDAV-клиент для Android-приложения Freadly.
 * Платформенный HttpURLConnection внутри Android не пропускает методы
 * PROPFIND и MKCOL, а fetch в WebView блокируется CORS, поэтому запросы идут
 * через OkHttp напрямую.
 */
@CapacitorPlugin(name = "WebDav")
public class WebDavPlugin extends Plugin {

    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    @PluginMethod
    public void request(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Не указан адрес запроса");
            return;
        }
        final String method = call.getString("method", "GET").toUpperCase(Locale.US);
        final JSObject headers = call.getObject("headers");
        final String body = call.getString("body");
        final String responseType = call.getString("responseType", "text");

        getBridge().execute(() -> {
            try {
                Request.Builder builder = new Request.Builder().url(url);
                String contentType = null;
                if (headers != null) {
                    Iterator<String> keys = headers.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = headers.getString(key);
                        if (value == null) continue;
                        if ("content-type".equalsIgnoreCase(key)) contentType = value;
                        builder.header(key, value);
                    }
                }
                RequestBody requestBody = null;
                if (body != null) {
                    if (contentType == null) contentType = "application/octet-stream";
                    MediaType mediaType = MediaType.parse(contentType);
                    requestBody = RequestBody.create(mediaType, body);
                }
                builder.method(method, requestBody);

                try (Response response = client.newCall(builder.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    JSObject outHeaders = new JSObject();
                    for (String name : response.headers().names()) {
                        outHeaders.put(name.toLowerCase(Locale.US), response.header(name));
                    }
                    result.put("headers", outHeaders);
                    ResponseBody responseBody = response.body();
                    if (responseBody != null && !"HEAD".equals(method)) {
                        if ("base64".equalsIgnoreCase(responseType)) {
                            byte[] bytes = responseBody.bytes();
                            result.put("body", Base64.encodeToString(bytes, Base64.NO_WRAP));
                            result.put("bytes", bytes.length);
                        } else {
                            result.put("body", responseBody.string());
                        }
                    } else {
                        result.put("body", "");
                    }
                    call.resolve(result);
                }
            } catch (Exception err) {
                String message = err.getMessage();
                if (message == null || message.isEmpty()) message = "Ошибка сети";
                call.reject(message, err);
            }
        });
    }
}
