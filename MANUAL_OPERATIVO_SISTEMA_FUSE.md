# FUSE Control App — Manual Operativo y Ficha Técnica de Negocio

> **Destinatario Principal:** Samir (Owner / Dirección FUSE APPAREL) y Equipo Operativo (Almacén, Marketing y Administración).  
> **Propósito:** Explicar con lenguaje claro de negocio la arquitectura del sistema, el porqué de cada sección del Panel de Control y cómo fluyen los pedidos, el inventario y las boletas entre Shopify y BSale.  
> **Fecha de Emisión:** Noviembre 2026.  
> **Versión:** 2.0 (Producción / Hexagonal).

---

## 1. Visión General del Ecosistema

FUSE Control App es el **cerebro de integración central** que conecta la tienda online (**Shopify**) con el sistema de almacén y facturación (**ERP BSale Perú**).

### Principio Fundamental de Autoridad
* **ERP BSale:** Es el **maestro absoluto** de los productos, variantes y existencias físicas del almacén de Lima Norte. Lo que existe físicamente en almacén está registrado en BSale.
* **Shopify:** Es la **vitrina comercial y canal de venta**. Muestra las fotos, descripciones de marketing, precios de venta al público y recibe los pagos de los clientes.
* **FUSE Control App:** Trabaja silenciosamente las 24 horas para que ambos sistemas hablen el mismo idioma:
  1. Publica en Shopify solo lo que hay físicamente en BSale, aplicando el **Tope de Seguridad de 3 unidades** para evitar sobreventas.
  2. Cada vez que un cliente paga una orden en la web, genera de forma inmediata la **Boleta Interna en BSale**, sin duplicados y sin emitir boletas falsas ante caídas de internet.

```mermaid
flowchart LR
    subgraph TIENDA_WEB["1. CANAL DIGITAL (SHOPIFY)"]
        direction TB
        ShopifyStore["Tienda Online FUSE\n(nwfbnx-x4.myshopify.com)"]
        Marketing["Fotos Editoriales\nPrecios Web & Medidas"]
        ShopifyStore --- Marketing
    end

    subgraph CEREBRO["2. FUSE CONTROL APP (SERVIDOR INDEPENDIENTE)"]
        direction TB
        Engine["Motor de Reglas FUSE\n• Tope 3 de Stock\n• Anti-Duplicados (salesId)\n• Descuento por Empaque"]
        Database[("PostgreSQL\nHistorial de Ventas\n& Snapshots de Stock")]
        Dashboard["Panel de Control Web\n(http://localhost:3020)"]
        Engine <--> Database
        Engine <--> Dashboard
    end

    subgraph ERP_FISICO["3. ERP & ALMACÉN (BSALE PERÚ)"]
        direction TB
        BsaleStock["Almacén Físico\nLima Norte (Oficina 3)"]
        BsaleBilling["Emisión de Boletas\n(Docs Tipo 49 y 50)"]
        BsaleStock --- BsaleBilling
    end

    TIENDA_WEB <== "Ventas Pagadas\n(Webhooks & Polling)" ==> CEREBRO
    CEREBRO <== "Stock Efectivo min(Q,3)\n(Cada 5 min)" ==> TIENDA_WEB
    CEREBRO <== "Lectura de Existencias Físicas\n& Emisión de Boletas (dispatch=0)" ==> ERP_FISICO
```

---

## 2. Los 5 Flujos Operativos Paso a Paso

### Flujo 1: Ingreso de Nuevos Productos y Lanzamientos (Drops)

**¿Cómo funciona?**  
Cuando FUSE lanza una nueva colección o ingresa un lote de prendas, el trabajo se reparte naturalmente entre Marketing y Almacén:

1. **Almacén ingresa la mercadería en BSale:** Registra el ingreso físico de unidades (ej. 20 unidades) en la sucursal Lima Norte con su código SKU oficial (ej. `78735300741782` para talla M).
2. **Marketing arma la vitrina en Shopify:** Sube las fotos de alta resolución, la descripción comercial, define el precio (ej. S/ 159.00) y asigna las tallas (`S`, `M`, `L`). **Paso vital:** Asignar el mismo código SKU a cada talla.
3. **FUSE Control App activa el stock automáticamente:**
   - Detecta la prenda en Shopify y la vincula con su homóloga en BSale por el código SKU.
   - Lee que hay 20 unidades en almacén, aplica la regla de **Tope 3**, y publica **`3 unidades`** en la web.
   - La prenda queda **ACTIVA y disponible para la venta**.

```mermaid
sequenceDiagram
    autonumber
    actor Mkt as Marketing / Catálogo
    actor Alm as Almacén Lima Norte
    participant Sh as Shopify (Web)
    participant App as FUSE Control App
    participant Bs as BSale (ERP)

    Alm->>Bs: Ingresa guía de recepción física con código SKU (20 uds)
    Mkt->>Sh: Crea producto con fotos, precio y tallas (Asigna mismo SKU)
    Note over App: Ciclo automático cada 5 minutos
    App->>Bs: Consulta stock físico de la prenda
    Bs-->>App: Confirma 20 uds físicas en almacén
    App->>App: Aplica fórmula de protección: min(20, 3) = 3 uds
    App->>Sh: Publica 3 unidades disponibles para compra
    Note over Sh: Prenda ACTIVA en la web con stock seguro
```

---

### Flujo 2: Ciclo de Compra, Facturación y Prevención de Duplicados

**¿Cómo funciona?**  
Cada vez que un cliente completa una compra con tarjeta, Yape o pasarela web:

1. **Recepción instantánea:** Shopify notifica el pago mediante un webhook firmado criptográficamente (HMAC-SHA256).
2. **Extracción inteligente de DNI:** El sistema rescata automáticamente el DNI o RUC peruano del cliente desde los campos de dirección.
3. **Clasificación del tipo de documento:**
   - Si el cliente eligió **Recojo en Tienda Lima Norte (S/ 0)** $\to$ se clasifica como **Documento Tipo 49** (Recojo en Tienda).
   - Si el cliente eligió **Envío a Domicilio** $\to$ se clasifica como **Documento Tipo 50** y añade la variante de flete autorizada (`453` para Lima o `454` para Provincia).
4. **Emisión de la Boleta en BSale:**
   - Se envía a BSale con:
     - `salesId = "SHOPIFY-{numero_orden}"`: Candado que garantiza que si la red se corta y se reintenta el envío, BSale **jamás duplicará la boleta**.
     - `dispatch = 0`: Invariante comercial de FUSE: la prenda queda facturada pero **aún no sale físicamente del almacén** (no descuenta inventario de despacho hasta que se empaque).
     - `declareSii = 0`: Documento de control interno no tributario ante SUNAT.
5. **Retención de Stock en Vivo:** Desde ese milisegundo, la prenda vendida entra en estado de reserva para empaque, bajando el stock web disponible para evitar que otro cliente la gane.

```mermaid
flowchart TD
    Cliente([Cliente compra y paga en Shopify]) --> Webhook[Shopify emite Webhook orders/paid]
    Webhook --> ValidaFirma{¿Firma HMAC válida?}
    ValidaFirma -- No --> Bloqueo[Rechazar por seguridad HTTP 401]
    ValidaFirma -- Sí --> ExtraeDNI[Extraer DNI/RUC del cliente]

    ExtraeDNI --> EvaluaFlete{¿Modalidad de Entrega?}
    EvaluaFlete -- Recojo Lima Norte (S/ 0) --> Tipo49[Documento Tipo 49: Recojo en Tienda]
    EvaluaFlete -- Envío a Domicilio --> Tipo50[Documento Tipo 50: Boleta con Flete 453/454]

    Tipo49 --> EmiteBSale[Emitir Documento en BSale con salesId y dispatch=0]
    Tipo50 --> EmiteBSale

    EmiteBSale --> TimeoutCheck{¿Hubo timeout de red?}
    TimeoutCheck -- Sí --> Reconcilia[Reconciliar por salesId sin duplicar]
    TimeoutCheck -- No --> BoletaOK[Boleta Creada en BSale #]

    Reconcilia --> BoletaOK
    BoletaOK --> Retencion[Retener unidad vendida en Almacén]
    Retencion --> DespachoHub[Aparece en Gestión de Envíos para empaque]
```

---

### Flujo 3: Sincronización Continua de Stock (Regla del Tope 3)

**¿Por qué existe el Tope 3?**  
FUSE comercializa prendas exclusivas con alta rotación en tienda física y web simultáneamente. Si en la web se publicaran todas las existencias juntas (ej. 15 unidades), un pico de ventas online podría vender prendas que un cliente en tienda ya tiene en la mano hacia caja.

**La Regla de Negocio:**
$$\text{Stock Visible en Shopify} = \min\Big(\max\big(0, \text{Físico en BSale} - \text{Ventas Web por Despachar}\big), 3\Big)$$

* Si en almacén hay **14 unidades** y **0 retenciones** $\to$ la web muestra **`3 unidades`** (Tope 3).
* Si en almacén hay **2 unidades** y **0 retenciones** $\to$ la web muestra **`2 unidades`** (Poco Stock).
* Si en almacén hay **2 unidades** pero **1 compra web está en empaque** $\to$ la web muestra **`1 unidad`**.
* Si en almacén hay **0 unidades** $\to$ la web muestra **`0 unidades`** (Agotado).
* **Protección de Packs Compartidos (45 grupos):** Para conjuntos o promociones que comparten stock físico con prendas individuales, el sistema divide la capacidad para asegurar que nunca se sobreprometa inventario.

```mermaid
flowchart TD
    Cron([Cron Automático cada 300 segundos]) --> ConsultaBSale[Consultar Stock Físico Lima Norte]
    ConsultaBSale --> ConsultaReservas[Consultar Ventas Web Pendientes de Despacho]
    ConsultaReservas --> Resta[Físico Disponible = Físico - Ventas en Empaque]
    Resta --> EvaluaPacks{¿Pertenece a Pack Compartido?}
    EvaluaPacks -- Sí --> Reparto[Aplicar cota de capacidad de pack]
    EvaluaPacks -- No --> AplicaTope[Aplicar Tope Comercial: min Q, 3]
    Reparto --> AplicaTope
    AplicaTope --> ComparaDelta{¿El nuevo stock difiere de lo publicado en web?}
    ComparaDelta -- No (Sin cambio) --> Omite[Omitir llamada para ahorrar cuota API]
    ComparaDelta -- Sí (Hubo cambio) --> EnviaShopify[Actualizar Shopify mediante mutación batch]
```

---

### Flujo 4: Gestión de Empaque y Despacho en Almacén

**¿Cómo funciona en el día a día del operador de almacén?**
1. El encargado de almacén entra al módulo **Gestión de Envíos (`/shipping`)**.
2. La pantalla lista los pedidos reales listos para despacho agrupados en:
   - **Envíos a Domicilio:** Requieren embalaje en bolsa de despacho y rotulado para courier (Olva Courier / Shalom).
   - **Recojo en Tienda:** Requieren separación física en el estante de recojos de Lima Norte.
3. El operador presiona **`Exportar Manifiesto CSV`**:
   - Se descarga una planilla ordenada con número de orden, cliente, DNI, dirección de entrega y montos.
   - Esa planilla se le entrega al transportista o mensajero al momento de entregar las bolsas.

```mermaid
flowchart LR
    VentaCompletada[Venta Pagada Registrada] --> Hub[/shipping Gestión de Envíos/]
    Hub --> FiltroDomicilio[Pestaña: Envíos a Domicilio]
    Hub --> FiltroTienda[Pestaña: Recojos en Tienda]
    FiltroDomicilio --> Rotulado[Rotular paquete con DNI y Destino]
    FiltroTienda --> Estante[Separar en estante de retiro presencial]
    Rotulado --> ExportaCSV[Exportar Manifiesto CSV para Courier]
    ExportaCSV --> EntregaFisica([Entrega a Olva / Cliente retira en tienda])
```

---

### Flujo 5: Campañas de Precios a las 00:00 y Rollback Automático

**¿Cómo funciona en eventos como Cyber Wow o Black Friday?**
1. **Carga anticipada:** Marketing sube una planilla Excel simple con 3 columnas: `SKU`, `Precio_Normal`, `Precio_Oferta`.
2. **Snapshot de Seguridad:** El sistema respalda en la base de datos el precio exacto original de cada prenda antes de tocar nada.
3. **Ejecución a las 00:00:** En el segundo exacto de la medianoche, el sistema actualiza en masa los precios en Shopify.
4. **Rollback Automático a las 23:59:** Al finalizar la fecha límite de la campaña, el sistema restaura automáticamente todas las prendas a su precio original sin que nadie tenga que quedarse despierto de madrugada.
5. **Botón de Emergencia (Step-Up PIN):** Si gerencia decide frenar la oferta antes de hora, Samir o Farid pueden presionar "Revertir Ofertas" ingresando su PIN de seguridad de 6 dígitos.

```mermaid
sequenceDiagram
    autonumber
    actor Mkt as Marketing / Samir
    participant App as FUSE Control App
    participant DB as PostgreSQL (Snapshots)
    participant Sh as Shopify (Precios)

    Mkt->>App: Sube Excel de campaña (Ej. Cyber Wow)
    App->>DB: Guarda Snapshot de Precios Originales
    Note over App: Espera programada hasta las 00:00:00
    App->>Sh: Aplica precios de oferta en masa a las 00:00
    Note over Sh: Tienda con precios rebajados en vivo
    Note over App: Espera programada hasta las 23:59:59
    App->>DB: Lee precios del Snapshot original
    App->>Sh: Restaura precios de lista a las 23:59 automáticamente
    Note over Sh: Tienda vuelve a precios normales sin errores
```

---

## 3. Guía de Pantallas del Panel de Control

Cada pantalla del sistema fue diseñada con un rol y propósito específico dentro de la operación:

### 1. Panel General (`/overview`)
* **¿Para qué existe?** Es el tablero de control principal para Samir y gerencia. Permite ver la salud del negocio en un solo vistazo sin entrar a ver tablas técnicas.
* **Quién lo usa:** Samir (Owner), Farid (SuperAdmin), Administración.
* **Qué muestra:**
  * Total de pedidos extraídos y procesados.
  * Desglose rápido entre Envíos a Domicilio y Recojos en Tienda.
  * Total de prendas activas y monitoreadas.
  * Flujo de actividad en vivo con las últimas compras realizadas en la web.

### 2. Stock y Existencias (`/inventory`)
* **¿Para qué existe?** Monitorear en tiempo real **cuántas unidades físicas hay en almacén y cuántas están visibles en la tienda online**. Responde a la pregunta: *¿Qué prendas se están agotando?*
* **Quién lo usa:** Jefe de Almacén, Logística, Samir.
* **Qué muestra:**
  * **Semáforo visual:** En Stock (Tope 3), Poco Stock (1-2 unidades), Agotados (0 unidades) y En Proceso de Empaque (ventas retenidas).
  * **Alternador de Vista:** Permite cambiar con 1 clic entre **Vista en Filas (Acordeón por tallas)** y **Vista en Tarjetas (Cards con fotos reales de Shopify)**.
  * Botón **`Sincronizar Stock Ahora`** para forzar una lectura inmediata de BSale.

### 3. Homologación de SKUs (`/mappings`)
* **¿Para qué existe?** Es la **ficha de identidad técnica del catálogo**. Responde a la pregunta: *¿Qué prenda de la web corresponde a qué código de BSale?* **No maneja existencias** (las existencias están en *Stock y Existencias*).
* **Quién lo usa:** Encargado de Catálogo, Marketing al subir productos nuevos.
* **Qué muestra:**
  * La lista de modelos con sus códigos SKU de BSale y códigos de Shopify.
  * Alertas de prendas que tienen `sku: null` en Shopify para corregirlas.
  * Botón **`Vincular Nuevos Modelos por SKU`** para escanear y auto-vincular drops nuevos en segundos.

### 4. Registro de Ventas (`/sales`)
* **¿Para qué existe?** Es el libro de auditoría de todas las ventas que entraron por la web. Permite verificar que cada orden pagada de Shopify tenga su boleta emitida en BSale.
* **Quién lo usa:** Facturación, Administración, Samir.
* **Qué muestra:**
  * Número de pedido Shopify (ej. `#1718`).
  * Nombre y DNI del cliente.
  * Tipo de Comprobante emitido (Tipo 49 Recojo vs Tipo 50 Envío).
  * Estado del pedido (`RECEIVED`, `COMPLETED`, `RECONCILING`).
  * Botón **`Sincronizar Pedidos Ahora`** para traer ventas web al instante sin esperar el minuto del cron.

### 5. Bandeja de Validación (`/sales/review`)
* **¿Para qué existe?** Reemplaza y elimina para siempre la necesidad de abrir navegadores manuales con Google Chrome para buscar clientes. Si un cliente ingresó un DNI con un error tipográfico en la web, la orden cae aquí.
* **Quién lo usa:** Facturación / Operador.
* **Qué muestra:**
  * El pedido retenido con la discrepancia.
  * Permite validar la identidad del cliente o corregir el documento con 1 solo clic y reintentar la emisión de la boleta de forma segura.

### 6. Gestión de Envíos (`/shipping`)
* **¿Para qué existe?** Es el centro de operaciones diario del personal de empaque.
* **Quién lo usa:** Operadores de Almacén y Despacho.
* **Qué muestra:**
  * Lista de paquetes clasificados por destino (Lima vs Provincia vs Tienda).
  * Instrucción de rotulado para Olva Courier / Shalom.
  * Botón **`Exportar Manifiesto CSV`** para imprimir la planilla de entrega al transportista.

### 7. Campañas y Ofertas (`/campaigns`)
* **¿Para qué existe?** Programar promociones nocturnas (00:00 a 23:59) mediante planillas Excel con reversión automática.
* **Quién lo usa:** Samir (Owner) y Marketing.
* **Qué muestra:**
  * Historial de snapshots de precios respaldados.
  * Botón de Rollback de emergencia con protección de PIN Step-Up.

---

## 4. Preguntas Frecuentes y Respuestas Rápidas para Samir

#### ¿Por qué el sistema no crea las fotos y títulos en Shopify cuando ingreso mercadería en BSale?
Porque BSale no almacena fotos editoriales de moda ni descripciones de marketing. El flujo correcto es: Marketing sube las fotos y precios en Shopify asignando el SKU, Almacén ingresa el stock en BSale con el mismo SKU, y el sistema los enlaza automáticamente en su siguiente ciclo.

#### ¿Qué pasa si la conexión a internet de la tienda se cae mientras un cliente compra?
El sistema cuenta con un candado de idempotencia (`salesId = "SHOPIFY-{id}"`). Cuando la conexión regresa, el sistema consulta primero a BSale si la boleta ya fue creada antes de intentar cualquier escritura. **Es técnicamente imposible que se emita una boleta doble por una caída de red.**

#### ¿Por qué algunas prendas en Shopify tenían stock 0 si en BSale había unidades?
Porque antes de esta integración, en Shopify el campo `SKU` había quedado vacío en muchas variantes. Como BSale se comunica exclusivamente mediante códigos SKU, al no tener código no sabía a qué prenda correspondía. Con la matriz de equivalencias y la carga de stock que realizamos, las prendas quedan vinculadas y su stock se sincroniza de forma determinista.

#### ¿Qué pasa si una prenda se agota físicamente en la tienda de Lima Norte?
En el siguiente ciclo de 5 minutos, el sistema detecta que el stock físico llegó a 0 y actualiza automáticamente la tienda Shopify a `0 unidades` (Agotado), impidiendo que ningún cliente web pueda comprar una prenda que ya no existe en el estante.

---

## 5. Matriz de Roles y Accesos (Seguridad RBAC)

| Módulo | SuperAdmin (`Sa` - Farid) | Dueño (`Ow` - Samir) | Operador (`Op` - Almacén) | Catálogo (`Cat` - Mkt) |
| :--- | :---: | :---: | :---: | :---: |
| **Panel General (`/overview`)** | Total | Total | Lectura | Lectura |
| **Stock y Existencias (`/inventory`)** | Total + Sincronización | Total + Sincronización | Lectura | Lectura |
| **Homologación de SKUs (`/mappings`)** | Total + Escaneo | Total + Escaneo | Sin Acceso | Total |
| **Registro de Ventas (`/sales`)** | Total + Reconciliación | Total + Reconciliación | Lectura | Sin Acceso |
| **Validación de DNI (`/sales/review`)** | Total | Total | Corrección DNI | Sin Acceso |
| **Gestión de Envíos (`/shipping`)** | Total + CSV | Total + CSV | Total + CSV | Sin Acceso |
| **Campañas 00:00 (`/campaigns`)** | Total + PIN Step-Up | Total + PIN Step-Up | Sin Acceso | Carga Excel |

---
*Manual aprobado y certificado para FUSE APPAREL bajo arquitectura limpia, Hexagonal Ports & Adapters y metodología ODD.*
