import styles from '../../App.module.css';
import { PublicFooter } from '../../components/PublicFooter.tsx';
import { PublicNavbar } from '../../components/PublicNavbar.tsx';

const content = {
  privacy: {
    title: 'Privacidad',
    introduction: 'Qué información usa KPASÓ y qué se comparte con otras personas.',
    sections: [
      { title: 'Ubicación y contenido público', text: 'El título es público; algunos avisos anteriores todavía muestran su descripción hasta que vencen.\n\nGuardamos el punto elegido para validar la zona, pero solo mostramos una ubicación aproximada en celdas de unos 250 m. Esa aproximación no garantiza anonimato: evitá incluir domicilios, teléfonos, nombres o datos sensibles en el aviso.' },
      { title: 'Participación y cookies', text: 'Usamos un identificador de navegador en una cookie para asociar tus reacciones y reportes y reducir duplicados.\n\nLos límites de abuso también consideran temporalmente una versión seudonimizada de la IP. Una IP compartida no identifica a una sola persona. Los reportes no son públicos; solo los revisa moderación.' },
      { title: 'Plazos y eliminación', text: 'Los avisos salen del mapa de calor como máximo a las 72 horas y del listado a las 144 horas. Avisos, reacciones y reportes se eliminan automáticamente a partir de los 14 días y se excluyen de las copias de respaldo del proyecto.' },
      { title: 'Servicios externos', text: 'El mapa descarga recursos de OpenFreeMap basados en OpenStreetMap. Si se solicita una verificación contra abuso, puede cargarse Cloudflare Turnstile. Al conectarse a estos servicios, el navegador les comunica datos de conexión, incluida la IP.' },
      { title: 'Revisión antes de publicar', text: 'Todos los avisos nuevos pasan por una revisión automática antes de publicarse. Gemini revisa las normas y estima la gravedad usando solo el título (hasta 120 caracteres) y el tipo de aviso; no recibe descripción ni ubicación.\n\nUn filtro reemplaza patrones conocidos de datos personales, aunque puede pasar por alto otras formas. Si la revisión rechaza el título o el servicio no responde, el aviso no se guarda y el formulario conserva el borrador.\n\nSegún el nivel de la cuenta de Google, el texto enviado puede usarse para mejorar productos, conservarse hasta 55 días para prevenir abusos y revisarse por personal autorizado. La decisión no verifica si un hecho es cierto.' },
    ],
  },
  terms: {
    title: 'Normas de uso',
    introduction: 'Compartí información local útil, verificable y respetuosa.',
    sections: [
      { title: 'Qué publicar', text: 'Informá hechos que estén ocurriendo en Santa Fe, Santo Tomé o las localidades habilitadas. Elegí una categoría y una ubicación cercana al hecho. Resumí lo que observaste en el título y distinguí lo confirmado de lo que no sabés.' },
      { title: 'Qué evitar', text: 'No publiques datos personales, amenazas, acoso, contenido discriminatorio, publicidad ni información engañosa. No dupliques avisos ni coordines reacciones o reportes para manipular su visibilidad.' },
      { title: 'Reacciones, reportes y moderación', text: 'Usá Sigue y Ya pasó para indicar si el hecho continúa. Reportá contenido que incumpla estas normas usando el motivo correspondiente. La revisión automática decide si un aviso puede publicarse; después de publicado, los reportes no lo ocultan y una persona moderadora decide si ocultarlo, restaurarlo o corregir su gravedad con un motivo registrado. Ningún análisis confirma que un hecho sea cierto.' },
      { title: 'Alcance y emergencias', text: 'Los avisos los publica la comunidad y pueden estar incompletos o desactualizados. No son comunicaciones oficiales ni un servicio de emergencias. Ante un riesgo inmediato, buscá asistencia por los canales de emergencia correspondientes.' },
    ],
  },
  help: {
    title: 'Cómo funciona KPASÓ',
    introduction: 'Consultá qué está pasando cerca y ayudá a mantener los avisos actualizados.',
    sections: [
      { title: 'Explorar el mapa y la lista', text: 'Filtrá por localidad, categoría y período. El mapa reúne como máximo las últimas 72 horas; la lista permite consultar hasta 144 horas. Las localidades y barrios se muestran solo cuando la cobertura disponible permite identificarlos.' },
      { title: 'Leer la gravedad estimada', text: 'El color indica gravedad estimada: gris sin determinar, azul informativo, amarillo precaución, naranja peligro alto y rojo peligro crítico. Gemini la estima según el título y la categoría; moderación puede corregirla. No verifica el hecho ni significa que otra zona sea segura.\n\nCada agrupación conserva su nivel más alto. Tocá una zona para consultar los avisos y sus cantidades por nivel. La ubicación siempre es aproximada. En pantallas pequeñas, abrí la leyenda para ver la escala completa.' },
      { title: 'Publicar un aviso', text: 'Escribí un título de hasta 120 caracteres y marcá el lugar aproximado. Al enviar, una revisión automática comprueba las normas y estima la gravedad antes de guardarlo. Si no se aprueba o el servicio no está disponible, el aviso no se publica y conservamos el formulario.' },
      { title: 'Reaccionar o reportar', text: 'Elegí Sigue si el hecho continúa o Ya pasó si terminó. Podés cambiar tu reacción; repetirla no suma otra. Estas señales no prolongan la duración del aviso. Si el contenido incumple las normas, usá Reportar aviso.' },
      { title: 'Cuando falla una consulta', text: 'KPASÓ intenta recuperar las consultas automáticamente y conserva la última información disponible cuando puede. No tenés que pulsar un botón de reintento. Publicaciones, reacciones y reportes nunca se vuelven a enviar por sí solos.' },
    ],
  },
} as const;

export type InformationTopic = keyof typeof content;

export function InformationPage({ topic }: { topic: InformationTopic }) {
  const page = content[topic];
  return <div className={`${styles.page} ${styles.informationPage}`}>
    <a className={styles.skip} href="#information-content">Saltar al contenido</a>
    <PublicNavbar current={topic} />
    <main id="information-content" className={styles.informationMain} tabIndex={-1}>
      <h1 tabIndex={-1} className={styles.informationTitle}>{page.title}</h1>
      <p className={styles.informationIntroduction}>{page.introduction}</p>
      <div className={styles.informationSections}>
        {page.sections.map(({ title, text }) => <section className={styles.informationSection} key={title}>
          <h2>{title}</h2>
          <div className={styles.informationParagraphs}>{text.split("\n\n").map((paragraph) => <p key={paragraph}>{paragraph}</p>)}</div>
        </section>)}
      </div>
    </main>
    <PublicFooter />
  </div>;
}
