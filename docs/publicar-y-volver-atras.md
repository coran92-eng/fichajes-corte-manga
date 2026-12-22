# Publicar y volver a la versión anterior

## Publicar
Lo que se junta en la rama `main` de GitHub lo publica Vercel solo, en uno o dos minutos.
Antes de juntarlo, en el *pull request* de GitHub las **Pruebas** tienen que salir en verde.
Entre ellas está `npm run arranca`, que comprueba que cada función arranca igual que en Vercel.

Después de publicar, abre la app en un móvil y comprueba que se puede entrar.
Mejor no publicar en hora de apertura o de cambio de turno.

## Volver a la versión anterior (si algo se ha roto)
1. Entra en Vercel → el proyecto de la app → **Deployments**.
2. Busca el despliegue de **Production** anterior al que ha fallado.
3. Pulsa **⋯ → Instant Rollback** (o **Promote to Production**). Según el plan de Vercel, puede que solo deje volver al inmediatamente anterior.
4. Abre la app y comprueba que funciona.

Ten en cuenta:
- Vuelve atrás el programa, **no los datos**: los fichajes hechos se quedan.
- Mientras dure la vuelta atrás, Vercel puede no publicar solo lo nuevo. Cuando esté arreglado, promociona el despliegue nuevo (**⋯ → Promote to Production**).
- Si cambiaste una variable de entorno, volver atrás no la deshace.
