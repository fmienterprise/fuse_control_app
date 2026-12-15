import {
  parseAddress2Choice,
  parseNoteAttributes,
  resolveCustomerDeliveryChoice,
} from './customer-delivery-choice';

describe('P3 — parser estricto de Address2', () => {
  it('cada formato de la tabla deriva modo/courier/agencia', () => {
    expect(parseAddress2Choice('RECOJO EN TIENDA - LOS OLIVOS')).toMatchObject({
      deliveryMode: 'store_pickup',
      courier: null,
      branchId: null,
    });
    expect(parseAddress2Choice('OLVA - DOMICILIO')).toMatchObject({
      deliveryMode: 'home_delivery',
      courier: 'olva',
    });
    expect(parseAddress2Choice('SHALOM - DOMICILIO')).toMatchObject({
      deliveryMode: 'home_delivery',
      courier: 'shalom',
    });
    expect(parseAddress2Choice('OLVA - AGENCIA 86 - ACOBAMBA (HCV)')).toMatchObject({
      deliveryMode: 'courier_branch',
      courier: 'olva',
      branchId: '86',
    });
    expect(parseAddress2Choice('SHALOM - AGENCIA 175 - PRO')).toMatchObject({
      deliveryMode: 'courier_branch',
      courier: 'shalom',
      branchId: '175',
      branchName: 'PRO',
    });
  });

  it('tolera minúsculas, acentos y espacios irregulares', () => {
    expect(parseAddress2Choice('  olva  -  domicilio ')).toMatchObject({
      deliveryMode: 'home_delivery',
      courier: 'olva',
    });
    expect(parseAddress2Choice('Shalom - Agencia 175 - Pró')).toMatchObject({
      courier: 'shalom',
      branchId: '175',
    });
  });

  it('texto libre cualquiera NO se interpreta (hint vacío, sin error)', () => {
    for (const raw of [
      '',
      '   ',
      null,
      undefined,
      'Casa con reja negra',
      'Referencia: frente al parque',
      'Quiero Shalom porfa', // texto libre: no es el formato P3
      'OLVA', // sin modo: no es el formato P3
      'AGENCIA 175 - PRO', // sin courier: no es el formato P3
    ] as const) {
      expect(parseAddress2Choice(raw as any)).toBeNull();
    }
  });
});

describe('P2 — parser de note_attributes', () => {
  it('lee las claves del contrato en arreglo [{name,value}]', () => {
    expect(
      parseNoteAttributes([
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '175' },
        { name: 'branch_name', value: 'PRO' },
        { name: 'branch_address', value: 'AV. LOS PROCERES 21' },
        { name: 'branch_department', value: 'LIMA' },
      ]),
    ).toMatchObject({
      deliveryMode: 'courier_branch',
      courier: 'shalom',
      branchId: '175',
      branchName: 'PRO',
      branchAddress: 'AV. LOS PROCERES 21',
      branchDepartment: 'LIMA',
      source: 'NOTE_ATTRIBUTES',
    });
  });

  it('acepta objeto plano y claves en otra capitalización', () => {
    expect(
      parseNoteAttributes({ Delivery_Mode: 'store_pickup' }),
    ).toMatchObject({ deliveryMode: 'store_pickup', courier: null });
    expect(
      parseNoteAttributes([{ name: 'delivery_mode', value: 'HOME_DELIVERY' }, { name: 'courier', value: 'OLVA' }]),
    ).toMatchObject({ deliveryMode: 'home_delivery', courier: 'olva' });
  });

  it('sin delivery_mode válido no hay elección (regresión cero)', () => {
    expect(parseNoteAttributes(null)).toBeNull();
    expect(parseNoteAttributes([])).toBeNull();
    expect(parseNoteAttributes([{ name: 'courier', value: 'olva' }])).toBeNull();
    expect(
      parseNoteAttributes([{ name: 'delivery_mode', value: 'teleport' }]),
    ).toBeNull();
  });
});

describe('P2/P3 — resolución con precedencia y marca de conflicto', () => {
  it('los atributos P2 mandan sobre Address2 y no hay conflicto si coinciden', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '175' },
      ],
      address2: 'SHALOM - AGENCIA 175 - PRO',
    });
    expect(resolved.choice).toMatchObject({
      deliveryMode: 'courier_branch',
      courier: 'shalom',
      branchId: '175',
      source: 'NOTE_ATTRIBUTES',
    });
    expect(resolved.conflict).toBe(false);
  });

  it('P2 manda y marca conflicto cuando Address2 contradice (courier distinto)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
      ],
      address2: 'SHALOM - DOMICILIO',
    });
    expect(resolved.choice).toMatchObject({ courier: 'olva' });
    expect(resolved.conflict).toBe(true);
  });

  it('recojo P2 vs envío en Address2 también es conflicto', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.choice).toMatchObject({ deliveryMode: 'store_pickup' });
    expect(resolved.conflict).toBe(true);
  });

  it('sin atributos P2 manda Address2 (P3.2)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: null,
      address2: 'SHALOM - AGENCIA 175 - PRO',
    });
    expect(resolved.choice).toMatchObject({
      deliveryMode: 'courier_branch',
      courier: 'shalom',
      branchId: '175',
      source: 'ADDRESS2',
    });
    expect(resolved.conflict).toBe(false);
  });

  it('sin ninguna señal la elección es null (comportamiento actual intacto)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: null,
      address2: 'Casa con reja negra',
    });
    expect(resolved.choice).toBeNull();
    expect(resolved.conflict).toBe(false);
  });

  it('branch_id inexistente: conserva la elección y branchFound=false (P4.3)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '999999' },
        { name: 'branch_name', value: 'AGENCIA FANTASMA' },
      ],
      address2: null,
    });
    expect(resolved.choice).toMatchObject({
      branchId: '999999',
      branchName: 'AGENCIA FANTASMA',
    });
    expect(resolved.branchFound).toBe(false);
  });

  it('branch_id del catálogo vigente: branchFound=true y rellena datos faltantes', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '175' },
      ],
      address2: null,
    });
    expect(resolved.branchFound).toBe(true);
    expect(resolved.choice?.branchName).toBeTruthy();
    expect(resolved.choice?.branchDepartment).toBe('LIMA');
  });
});

describe('Pin de domicilio — sufijo de coordenadas en Address2 (tema vivo)', () => {
  const NOTAS_DOMICILIO_OLVA = [
    { name: 'delivery_mode', value: 'home_delivery' },
    { name: 'courier', value: 'olva' },
  ];

  it('ejemplo real del tema: persiste lat/lng del pin con precisión completa', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: NOTAS_DOMICILIO_OLVA,
      address2: 'OLVA - DOMICILIO | -12.059938219964755,-77.0519256591797',
    });
    expect(resolved.choice).toMatchObject({
      deliveryMode: 'home_delivery',
      courier: 'olva',
    });
    expect(resolved.deliveryLatitude).toBe(-12.059938219964755);
    expect(resolved.deliveryLongitude).toBe(-77.0519256591797);
    expect(resolved.conflict).toBe(false);
  });

  it('domicilio sin pin (Address2 pelado): coordenadas null, sin error', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: NOTAS_DOMICILIO_OLVA,
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.choice?.deliveryMode).toBe('home_delivery');
    expect(resolved.deliveryLatitude).toBeNull();
    expect(resolved.deliveryLongitude).toBeNull();
  });

  it('sin atributos P2 el pin manda igual (fuente ADDRESS2)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: null,
      address2: 'SHALOM - DOMICILIO | -12.1000001,-77.2000002',
    });
    expect(resolved.choice).toMatchObject({
      deliveryMode: 'home_delivery',
      courier: 'shalom',
      source: 'ADDRESS2',
    });
    expect(resolved.deliveryLatitude).toBe(-12.1000001);
    expect(resolved.deliveryLongitude).toBe(-77.2000002);
  });

  it('sufijo inválido: tramo 1 sigue mandando y coordenadas quedan null', () => {
    for (const address2 of [
      'OLVA - DOMICILIO | -999,0',
      'OLVA - DOMICILIO | abc',
      'OLVA - DOMICILIO | 0,0',
      'OLVA - DOMICILIO | -12.5',
    ]) {
      const resolved = resolveCustomerDeliveryChoice({
        noteAttributes: NOTAS_DOMICILIO_OLVA,
        address2,
      });
      expect(resolved.choice?.deliveryMode).toBe('home_delivery');
      expect(resolved.deliveryLatitude).toBeNull();
      expect(resolved.deliveryLongitude).toBeNull();
    }
  });

  it('el sufijo solo vale en domicilio: recojo y sucursal lo ignoran', () => {
    const recojo = resolveCustomerDeliveryChoice({
      noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      address2: 'RECOJO EN TIENDA - LOS OLIVOS | -12.0599,-77.0519',
    });
    expect(recojo.choice?.deliveryMode).toBe('store_pickup');
    expect(recojo.deliveryLatitude).toBeNull();
    expect(recojo.deliveryLongitude).toBeNull();

    const sucursal = resolveCustomerDeliveryChoice({
      noteAttributes: null,
      address2: 'SHALOM - AGENCIA 175 - PRO | -12.0599,-77.0519',
    });
    expect(sucursal.choice).toMatchObject({
      deliveryMode: 'courier_branch',
      branchId: '175',
    });
    expect(sucursal.deliveryLatitude).toBeNull();
    expect(sucursal.deliveryLongitude).toBeNull();
  });

  it('P2 sucursal vs Address2 domicilio con pin: conflicto y sin coordenadas (manda P2)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '175' },
      ],
      address2: 'OLVA - DOMICILIO | -12.0599,-77.0519',
    });
    expect(resolved.choice?.deliveryMode).toBe('courier_branch');
    expect(resolved.conflict).toBe(true);
    expect(resolved.deliveryLatitude).toBeNull();
    expect(resolved.deliveryLongitude).toBeNull();
  });
});

describe('Instagram en domicilio — tercer tramo opcional de Address2', () => {
  const NOTAS_DOMICILIO_OLVA = [
    { name: 'delivery_mode', value: 'home_delivery' },
    { name: 'courier', value: 'olva' },
  ];

  it('ejemplo del tema: coords tramo 2 + IG tramo 3 persisten ambos', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: NOTAS_DOMICILIO_OLVA,
      address2: 'OLVA - DOMICILIO | -12.039792735463074,-77.0793914794922 | @fuseprueba1',
    });
    expect(resolved.deliveryLatitude).toBe(-12.039792735463074);
    expect(resolved.deliveryLongitude).toBe(-77.0793914794922);
    expect(resolved.customerInstagram).toBe('@fuseprueba1');
  });

  it('sin tramo 3 → customerInstagram null, sin error (coords intactas)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: NOTAS_DOMICILIO_OLVA,
      address2: 'OLVA - DOMICILIO | -12.059938219964755,-77.0519256591797',
    });
    expect(resolved.deliveryLatitude).toBe(-12.059938219964755);
    expect(resolved.customerInstagram).toBeNull();
  });

  it('respaldo: atributo instagram_user cuando Address2 no trae tramo 3', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        ...NOTAS_DOMICILIO_OLVA,
        { name: 'instagram_user', value: '@fuseprueba1' },
      ],
      address2: 'OLVA - DOMICILIO | -12.059938219964755,-77.0519256591797',
    });
    expect(resolved.customerInstagram).toBe('@fuseprueba1');
  });

  it('respaldo: instagram_user sin @ se normaliza con @', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        ...NOTAS_DOMICILIO_OLVA,
        { name: 'instagram_user', value: 'fuseprueba1' },
      ],
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.customerInstagram).toBe('@fuseprueba1');
  });

  it('el IG solo vale en domicilio: recojo lo ignora', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [{ name: 'delivery_mode', value: 'store_pickup' }],
      address2: 'RECOJO EN TIENDA - LOS OLIVOS | -12.0599,-77.0519 | @fuseprueba1',
    });
    expect(resolved.choice?.deliveryMode).toBe('store_pickup');
    expect(resolved.customerInstagram).toBeNull();
  });

  it('tramo 3 inválido → IG null pero las coordenadas persisten', () => {
    for (const ig of ['fuseprueba1', '@con espacios', '@']) {
      const resolved = resolveCustomerDeliveryChoice({
        noteAttributes: NOTAS_DOMICILIO_OLVA,
        address2: `OLVA - DOMICILIO | -12.5,-77.5 | ${ig}`,
      });
      expect(resolved.deliveryLatitude).toBe(-12.5);
      expect(resolved.deliveryLongitude).toBe(-77.5);
      expect(resolved.customerInstagram).toBeNull();
    }
  });
});

describe('Claves limpias del tema — customer_instagram / delivery_zip / delivery_region', () => {
  it('domicilio: las tres claves viajan junto a delivery_mode/district y se resuelven', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
        { name: 'delivery_address2_exact', value: 'OLVA - DOMICILIO' },
        { name: 'delivery_district', value: 'Surquillo' },
        { name: 'customer_instagram', value: '@mery.ig' },
        { name: 'delivery_zip', value: '000000' },
        { name: 'delivery_region', value: 'PE-LMA' },
      ],
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.choice?.deliveryMode).toBe('home_delivery');
    expect(resolved.customerInstagram).toBe('@mery.ig');
    expect(resolved.deliveryZip).toBe('000000');
    expect(resolved.deliveryRegion).toBe('PE-LMA');
    expect(resolved.deliveryLatitude).toBeNull();
  });

  it('customer_instagram manda sobre el tramo 3 de Address2 y sobre instagram_user', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
        { name: 'customer_instagram', value: '@limpia' },
        { name: 'instagram_user', value: '@respaldo' },
      ],
      address2: 'OLVA - DOMICILIO | -12.5,-77.5 | @deladdress2',
    });
    expect(resolved.customerInstagram).toBe('@limpia');
  });

  it('customer_instagram inválido se ignora y cae al respaldo instagram_user', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
        { name: 'customer_instagram', value: '@con espacios' },
        { name: 'instagram_user', value: '@respaldo' },
      ],
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.customerInstagram).toBe('@respaldo');
  });

  it('claves vacías → null, sin error', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
        { name: 'customer_instagram', value: '' },
        { name: 'delivery_zip', value: '' },
        { name: 'delivery_region', value: '' },
      ],
      address2: 'OLVA - DOMICILIO',
    });
    expect(resolved.customerInstagram).toBeNull();
    expect(resolved.deliveryZip).toBeNull();
    expect(resolved.deliveryRegion).toBeNull();
  });

  it('agencia: CP real de la agencia y su región se persisten', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'courier_branch' },
        { name: 'courier', value: 'shalom' },
        { name: 'branch_id', value: '175' },
        { name: 'delivery_zip', value: '04001' },
        { name: 'delivery_region', value: 'PE-ARE' },
      ],
      address2: null,
    });
    expect(resolved.choice?.deliveryMode).toBe('courier_branch');
    expect(resolved.deliveryZip).toBe('04001');
    expect(resolved.deliveryRegion).toBe('PE-ARE');
  });

  it('retiro: zip vacío → null; región PE-LMA se persiste', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'store_pickup' },
        { name: 'delivery_zip', value: '' },
        { name: 'delivery_region', value: 'PE-LMA' },
      ],
      address2: 'RECOJO EN TIENDA - LOS OLIVOS',
    });
    expect(resolved.choice?.deliveryMode).toBe('store_pickup');
    expect(resolved.deliveryZip).toBeNull();
    expect(resolved.deliveryRegion).toBe('PE-LMA');
  });

  it('customer_instagram aplica en cualquier modo (clave limpia del tema)', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'store_pickup' },
        { name: 'customer_instagram', value: '@para.recojo' },
      ],
      address2: 'RECOJO EN TIENDA - LOS OLIVOS',
    });
    expect(resolved.customerInstagram).toBe('@para.recojo');
  });

  it('regresión: sin claves nuevas, zip/región null y el IG sigue saliendo del tramo 3', () => {
    const resolved = resolveCustomerDeliveryChoice({
      noteAttributes: [
        { name: 'delivery_mode', value: 'home_delivery' },
        { name: 'courier', value: 'olva' },
      ],
      address2: 'OLVA - DOMICILIO | -12.5,-77.5 | @fuseprueba1',
    });
    expect(resolved.customerInstagram).toBe('@fuseprueba1');
    expect(resolved.deliveryZip).toBeNull();
    expect(resolved.deliveryRegion).toBeNull();
  });
});
